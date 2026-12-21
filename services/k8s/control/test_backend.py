"""The executor's lifecycle must match what the Node dispatcher assumes.

The two properties worth protecting: spawn accepts without waiting, and read
never turns a transient problem into a terminal failure. Getting the second
wrong loses a run permanently, so most of this file is about that.
"""
import base64, json, sys, tempfile, time, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))

import registry
from backend import (KubernetesBackend, call_id_for, job_name_for,
                     JOB_TTL_SECONDS, RESULT_TTL_SECONDS, HANDOFF_TTL_SECONDS,
                     WARM_DEADLINE_GRACE_SECONDS, WARM_LABEL, MODEL_LABEL,
                     WARM_MAX_STARTS, WARM_RETRY_SECONDS, WARM_RECHECK_SECONDS)
from validation import validate_spawn

# Anchored near real time: the result-freshness check compares against actual
# file mtimes, so a far-future clock would make every fresh result look expired.
NOW = time.time()


class FakeClient:
    """Records calls and can be told to fail, so failure handling is testable."""

    def __init__(self):
        self.jobs, self.secrets = {}, {}
        self.pods = []
        self.fail_job_create = False
        self.fail_read = False
        self.created_order = []
        self.deleted_jobs = []
        self.created_at = {}

    def create_secret(self, ns, body):
        self.secrets[body["metadata"]["name"]] = body
        self.created_order.append(("secret", body["metadata"]["name"]))

    def delete_secret(self, ns, name):
        self.secrets.pop(name, None)

    def create_job(self, ns, body):
        if self.fail_job_create:
            raise RuntimeError("apiserver said no")
        self.jobs[body["metadata"]["name"]] = body
        self.created_order.append(("job", body["metadata"]["name"]))
        self.created_at[body["metadata"]["name"]] = self.now
        return "fake-job-uid"

    now = 0.0

    def read_job(self, ns, name):
        if self.fail_read:
            raise RuntimeError("apiserver unreachable")
        return self.jobs.get(name)

    def delete_job(self, ns, name):
        self.jobs.pop(name, None)
        self.deleted_jobs.append(name)

    @staticmethod
    def _matches(labels, selector):
        wanted = dict(pair.split("=", 1) for pair in selector.split(","))
        return all(labels.get(key) == value for key, value in wanted.items())

    def list_jobs(self, ns, label_selector):
        listed = []
        for name, body in self.jobs.items():
            labels = body["metadata"].get("labels", {})
            if not self._matches(labels, label_selector):
                continue
            status = body.get("status", {})
            listed.append({"name": name, "labels": labels,
                           "active": status.get("active", 0),
                           "succeeded": status.get("succeeded", 0),
                           "failed": status.get("failed", 0),
                           "created_at": self.created_at.get(name, 0.0)})
        return listed

    def list_pods(self, ns, label_selector):
        return [pod for pod in self.pods if self._matches(pod["labels"], label_selector)]

    def set_status(self, name, **status):
        self.jobs[name]["status"] = status


TEMPLATES = {
    "cpu-torch310": {"image": "reg/cpu-torch310:v1", "command": ["python", "-m", "worker"],
                     "pullPolicy": "Always",
                     "limits": {"cpu": "2", "memory": "2Gi"}, "requests": {"cpu": "200m", "memory": "512Mi"},
                     "resultsClaim": "om-results", "modelsClaim": "om-models"},
    "sd14": {"image": "reg/sd14:v1", "command": ["python", "-m", "worker"], "gpu": True,
             "runtimeClassName": "nvidia", "limits": {"cpu": "2", "memory": "16Gi"},
             "resultsClaim": "om-results", "modelsClaim": "om-models"},
    "sd14-warm": {"image": "reg/sd14:v1", "command": ["python", "-m", "worker"],
                  "warm": True, "warmCommand": ["python", "-m", "warm"], "gpu": True,
                  "runtimeClassName": "nvidia", "limits": {"cpu": "2", "memory": "16Gi"},
                  "resultsClaim": "om-results", "modelsClaim": "om-models"},
}
ATTEMPT = "attempt-abc123"


def accepted(attempt=ATTEMPT, deadline=NOW + 100):
    body = {"seed": 42, "deadline_at": deadline, "run_id": "run-1", "attempt_id": attempt,
            "accession_id": "dcgan-lsun-bedroom-64", "runtime_id": "dcgan-pytorch-cpu-v1",
            "preset_id": "dcgan-bedroom-64-v1",
            "parameters": {"model_id": "dcgan", "width": 64, "height": 64, "image_count": 1},
            "input": {"kind": "latent"}}
    return validate_spawn(body, registry.spec_for("dcgan"), "kubernetes-ampere", NOW)


class Base(unittest.TestCase):
    def setUp(self):
        self.results = Path(tempfile.mkdtemp())
        self.handoff = Path(tempfile.mkdtemp())
        self.client = FakeClient()
        self.offers = []
        self.offer_reply = {"state": "accepted"}
        self.offer_error = None
        # Movable, because a read deliberately does nothing if it already
        # checked within the last few seconds.
        self.now = NOW
        self.backend = KubernetesBackend(self.client, "oldmodels", TEMPLATES,
                                         results_root=str(self.results),
                                         image_id="im-test-image", clock=lambda: self.now,
                                         handoff_root=str(self.handoff),
                                         worker_token="t" * 48, post=self.post)

    def post(self, url, payload, timeout):
        self.offers.append((url, payload))
        if self.offer_error is not None:
            raise self.offer_error
        return self.offer_reply

    def warm_pod(self, model_id, ready=True, ip="10.1.2.3"):
        self.client.pods.append({"name": f"warm-{model_id}", "ip": ip, "phase": "Running",
                                 "ready": ready,
                                 "labels": {WARM_LABEL: "true", MODEL_LABEL: model_id}})

    def publish(self, attempt=ATTEMPT, receipt=None, png=b"\x89PNG\r\n\x1a\nbody"):
        directory = self.results / attempt
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "image.png").write_bytes(png)
        (directory / "receipt.json").write_text(json.dumps(receipt or {"model_id": "dcgan"}))
        return directory


class Spawn(Base):
    def test_spawn_creates_a_job_and_returns_a_dispatcher_shaped_call_id(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.assertEqual(call_id, call_id_for(ATTEMPT))
        job = self.client.jobs[job_name_for(call_id)]
        self.assertEqual(job["spec"]["backoffLimit"], 0, "a provider retry would double-generate")
        self.assertEqual(job["spec"]["activeDeadlineSeconds"], 100)
        pod = job["spec"]["template"]["spec"]
        self.assertFalse(pod["automountServiceAccountToken"], "a worker must not reach the API")
        self.assertTrue(pod["securityContext"]["runAsNonRoot"])
        self.assertEqual(pod["securityContext"]["runAsUser"], 65534)
        container = pod["containers"][0]
        self.assertEqual(container["securityContext"]["capabilities"]["drop"], ["ALL"])
        self.assertTrue(container["securityContext"]["readOnlyRootFilesystem"])
        self.assertFalse(container["securityContext"]["allowPrivilegeEscalation"])
        self.assertEqual(job["metadata"]["labels"]["app.kubernetes.io/component"], "worker",
                         "the deny-all egress policy selects on this label")
        self.assertEqual(container["imagePullPolicy"], "Always",
                         "a mutable tag must be re-pulled or a rebuilt worker is ignored")

    def test_caller_data_never_lands_in_the_job_object(self):
        body = {"seed": 7, "deadline_at": NOW + 300, "run_id": "r", "attempt_id": "att-sd",
                "accession_id": "sd14-original-fe4efff1",
                "runtime_id": "sd14-compvis-plms-ampere-v1", "preset_id": "sd14-plms-50",
                "parameters": {"model_id": "sd-1-4", "width": 512, "height": 512, "image_count": 1,
                               "steps": 50, "guidance_scale": 7.5, "sampler": "plms"},
                "prompt": "a secret prompt", "input": {"kind": "text", "prompt": "a secret prompt"}}
        ok = validate_spawn(body, registry.spec_for("sd-1-4"), "kubernetes-ampere", NOW)
        call_id = self.backend.spawn("sd-1-4", "sd14", ok)
        job = json.dumps(self.client.jobs[job_name_for(call_id)])
        self.assertNotIn("a secret prompt", job, "prompts must not be visible in kubectl output")
        secret = self.client.secrets[job_name_for(call_id)]
        request = json.loads(base64.b64decode(secret["data"]["request.json"]))
        self.assertEqual(request["prompt"], "a secret prompt")
        self.assertEqual(job_name_for(call_id), job_name_for(call_id))
        self.assertEqual(self.client.jobs[job_name_for(call_id)]["spec"]["template"]["spec"]["runtimeClassName"], "nvidia")
        self.assertEqual(
            self.client.jobs[job_name_for(call_id)]["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"]["nvidia.com/gpu"], 1)

    def test_private_sources_fit_secret_limit_and_expire_with_job(self):
        raw = b"opaque" * 699050
        request = dict(accepted(), source_png=raw)
        call_id = self.backend.spawn("dcgan", "cpu-torch310", request)
        name = job_name_for(call_id)
        pod = self.client.jobs[name]["spec"]["template"]["spec"]
        parts = pod["volumes"][0]["projected"]["sources"]
        result = b""
        for index, part in enumerate(parts):
            secret = self.client.secrets[part["secret"]["name"]]
            owner = secret["metadata"]["ownerReferences"][0]
            self.assertEqual(owner["uid"], "fake-job-uid")
            self.assertEqual(owner["name"], name)
            data = secret["data"]
            self.assertLess(sum(len(base64.b64decode(value)) for value in data.values()), 1024**2)
            key = "source.png" if not index else f"source.png.{index}"
            result += base64.b64decode(data[key])
        self.assertEqual(result, raw)

    def test_a_template_can_mount_the_archive_into_its_own_stage_root(self):
        # VQGAN resolves every artifact relative to one stage root and refuses
        # anything outside it, so its weights cannot be symlinked in from
        # /opt/models and arrive as mounts instead.
        mounts = [{"name": "models", "mountPath": "/opt/vqgan/checkpoints",
                   "subPath": "vqgan/checkpoints", "readOnly": True}]
        templates = dict(TEMPLATES, staged=dict(TEMPLATES["cpu-torch310"], extraMounts=mounts))
        backend = KubernetesBackend(self.client, "oldmodels", templates,
                                    results_root=str(self.results), handoff_root=str(self.handoff),
                                    image_id="im-test", clock=lambda: self.now)
        call_id = backend.spawn("dcgan", "staged", accepted())
        container = self.client.jobs[job_name_for(call_id)]["spec"]["template"]["spec"]["containers"][0]
        self.assertIn(mounts[0], container["volumeMounts"])

    def test_a_template_places_its_workers(self):
        # A mixed cluster can schedule a CPU worker on a node whose architecture
        # its image does not support, so placement comes from the template.
        placement = {"nodeSelector": {"kubernetes.io/hostname": "gpu-node"},
                     "tolerations": [{"key": "gpu", "operator": "Exists", "effect": "NoSchedule"}]}
        templates = dict(TEMPLATES, placed=dict(TEMPLATES["cpu-torch310"], **placement))
        backend = KubernetesBackend(self.client, "oldmodels", templates,
                                    results_root=str(self.results), handoff_root=str(self.handoff),
                                    image_id="im-test", clock=lambda: self.now)
        call_id = backend.spawn("dcgan", "placed", accepted())
        pod = self.client.jobs[job_name_for(call_id)]["spec"]["template"]["spec"]
        self.assertEqual(pod["nodeSelector"], placement["nodeSelector"])
        self.assertEqual(pod["tolerations"], placement["tolerations"])

    def test_a_template_without_placement_leaves_scheduling_alone(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        pod = self.client.jobs[job_name_for(call_id)]["spec"]["template"]["spec"]
        self.assertIsNone(pod["nodeSelector"])
        self.assertIsNone(pod["tolerations"])

    def test_a_template_without_a_command_is_refused(self):
        # Deferring to the image ENTRYPOINT once produced a container that
        # exited 0 in zero seconds, which the dispatcher could only report as a
        # timeout two minutes later.
        broken = dict(TEMPLATES, bad={k: v for k, v in TEMPLATES["cpu-torch310"].items() if k != "command"})
        backend = KubernetesBackend(self.client, "oldmodels", broken,
                                    results_root=str(self.results), image_id="im-test", clock=lambda: NOW)
        with self.assertRaises(KeyError):
            backend.spawn("dcgan", "bad", accepted())
        self.assertEqual(self.client.jobs, {}, "nothing is created for an unusable template")

    def test_a_failed_job_creation_leaves_nothing_addressable(self):
        self.client.fail_job_create = True
        with self.assertRaises(RuntimeError):
            self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.assertEqual(self.client.secrets, {}, "the orphaned secret must be cleaned up")


class Read(Base):
    def test_a_running_job_is_unresolved(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})

    def test_success_returns_the_published_result(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.publish(receipt={"model_id": "dcgan", "output_bytes": 14})
        self.client.set_status(job_name_for(call_id), succeeded=1)
        result = self.backend.read(call_id)
        self.assertEqual(result["state"], "completed")
        self.assertEqual(base64.b64decode(result["png_base64"]), b"\x89PNG\r\n\x1a\nbody")
        self.assertEqual(result["receipt"]["model_id"], "dcgan")

    def test_a_succeeded_job_whose_result_is_not_visible_yet_is_unresolved(self):
        # Modal hit exactly this: a committed result not yet visible to the reader.
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.client.set_status(job_name_for(call_id), succeeded=1)
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})
        # Half-published is also not a failure.
        (self.results / ATTEMPT).mkdir(parents=True)
        (self.results / ATTEMPT / "image.png").write_bytes(b"partial")
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})

    def test_a_terminal_job_failure_is_a_failure(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.client.set_status(job_name_for(call_id), failed=1)
        self.assertEqual(self.backend.read(call_id), {"state": "failed"})

    def test_output_published_before_a_nonzero_exit_still_counts(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.publish()
        self.client.set_status(job_name_for(call_id), failed=1)
        self.assertEqual(self.backend.read(call_id)["state"], "completed")

    def test_a_policy_rejection_is_reported_as_such(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.publish(receipt={"error_code": "policy_blocked"})
        self.client.set_status(job_name_for(call_id), succeeded=1)
        self.assertEqual(self.backend.read(call_id),
                         {"state": "failed", "error_code": "policy_blocked"})

    def test_transient_api_trouble_is_never_a_failure(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.client.fail_read = True
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"},
                         "an unreachable apiserver must not lose the run")

    def test_a_vanished_job_is_unresolved_not_failed(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.client.delete_job("oldmodels", job_name_for(call_id))
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})

    def test_a_malformed_call_id_is_unresolved(self):
        self.assertEqual(self.backend.read("not-a-call-id"), {"state": "unresolved"})

    def test_an_expired_result_is_not_served(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        directory = self.publish()
        import os
        stale = self.now - RESULT_TTL_SECONDS - 60
        os.utime(directory, (stale, stale))
        self.client.set_status(job_name_for(call_id), succeeded=1)
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})

    def test_an_oversized_result_is_refused(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.publish(png=b"x" * (4 * 1024 * 1024 + 1))
        self.client.set_status(job_name_for(call_id), succeeded=1)
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})


class Cancel(Base):
    def test_cancel_removes_the_job_and_its_secret(self):
        call_id = self.backend.spawn("dcgan", "cpu-torch310", accepted())
        self.assertEqual(self.backend.cancel(call_id), {"cancel_requested": True})
        self.assertEqual(self.client.jobs, {})
        self.assertEqual(self.client.secrets, {})

    def test_cancel_is_idempotent_and_never_raises(self):
        call_id = call_id_for("never-existed")
        self.assertEqual(self.backend.cancel(call_id), {"cancel_requested": True})



def sd14_accepted(attempt="att-sd", prompt="a secret prompt", deadline=NOW + 300):
    body = {"seed": 7, "deadline_at": deadline, "run_id": "r", "attempt_id": attempt,
            "accession_id": "sd14-original-fe4efff1",
            "runtime_id": "sd14-compvis-plms-ampere-v1", "preset_id": "sd14-plms-50",
            "parameters": {"model_id": "sd-1-4", "width": 512, "height": 512, "image_count": 1,
                           "steps": 50, "guidance_scale": 7.5, "sampler": "plms"},
            "prompt": prompt, "input": {"kind": "text", "prompt": prompt}}
    return validate_spawn(body, registry.spec_for("sd-1-4"), "kubernetes-ampere", NOW)


class Warm(Base):
    """A warm template moves the Job from per attempt to per model. What must not
    move: spawn accepts without waiting, read never invents a failure, and the
    caller's prompt never appears in an API object."""

    def warm_job(self):
        warm = [name for name, body in self.client.jobs.items()
                if name.startswith("om-warm-") and not body.get("status", {}).get("succeeded")]
        self.assertEqual(len(warm), 1, f"expected exactly one live warm Job, got {warm}")
        return self.client.jobs[warm[0]]

    def test_spawn_creates_one_job_per_model_not_per_attempt(self):
        first = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted("att-one"))
        second = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted("att-two"))
        self.assertNotEqual(first, second)
        job = self.warm_job()
        self.assertNotIn(job_name_for(first), self.client.jobs,
                         "a warm template must not also create a per-attempt Job")
        self.assertEqual(self.client.secrets, {}, "no per-attempt Secret is needed")
        self.assertEqual(job["metadata"]["labels"][MODEL_LABEL], "sd-1-4")
        self.assertEqual(job["spec"]["template"]["spec"]["containers"][0]["command"],
                         ["python", "-m", "warm"])

    def test_the_prompt_is_in_the_handoff_record_and_nowhere_in_the_api(self):
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        self.assertNotIn("a secret prompt", json.dumps(self.client.jobs),
                         "prompts must not be visible in kubectl output")
        record = json.loads((self.handoff / f"{call_id}.json").read_text())
        self.assertEqual(record["request"]["prompt"], "a secret prompt")
        self.assertEqual(record["attempt_id"], "att-sd")
        self.assertEqual(oct((self.handoff / f"{call_id}.json").stat().st_mode)[-3:], "640")

    def test_a_request_for_another_model_evicts_the_resident_one(self):
        self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        resident = self.warm_job()["metadata"]["name"]
        self.client.set_status(resident, active=1)
        self.backend.spawn("dcgan", "cpu-torch310", accepted())
        # The CPU model does not touch the GPU, so nothing is evicted for it.
        self.assertNotIn(resident, self.client.deleted_jobs)
        # A cold GPU attempt does: the card admits exactly one pod.
        self.backend.spawn("sd-1-4", "sd14", sd14_accepted("att-cold"))
        self.assertIn(resident, self.client.deleted_jobs)
        self.assertNotIn(resident, self.client.jobs)

    def test_a_warm_worker_is_placed_like_a_cold_one(self):
        selector = {"kubernetes.io/hostname": "gpu-node"}
        templates = dict(TEMPLATES, **{"sd14-warm": dict(TEMPLATES["sd14-warm"], nodeSelector=selector)})
        backend = KubernetesBackend(self.client, "oldmodels", templates,
                                    results_root=str(self.results), handoff_root=str(self.handoff),
                                    image_id="im-test", clock=lambda: self.now,
                                    worker_token="t" * 48, post=self.post)
        backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        self.assertEqual(self.warm_job()["spec"]["template"]["spec"]["nodeSelector"], selector)

    def test_the_absolute_cap_is_enforced_by_kubernetes_and_never_restarts(self):
        self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        spec = self.warm_job()["spec"]
        self.assertEqual(spec["backoffLimit"], 0,
                         "a restarted worker would take the GPU back after releasing it")
        self.assertEqual(spec["activeDeadlineSeconds"],
                         self.backend.warm_max_seconds + WARM_DEADLINE_GRACE_SECONDS,
                         "the backstop must outlast the longest attempt in flight at the cap")

    def test_work_is_offered_only_to_a_ready_pod(self):
        self.warm_pod("sd-1-4", ready=False)
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        self.assertEqual(self.offers, [], "a pod still loading its model is not offered work")
        self.client.pods[0]["ready"] = True
        self.now += 30
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})
        url, payload = self.offers[-1]
        self.assertEqual(url, "http://10.1.2.3:8080/attempt")
        self.assertEqual(payload["call_id"], call_id)
        self.assertEqual(payload["token"], "t" * 48)

    def test_reads_do_not_re_offer_several_times_a_second(self):
        # dispatcher.tick() runs inside every authenticated poll, so a browser
        # watching one run would otherwise list Jobs and post to the worker on
        # every poll.
        self.warm_pod("sd-1-4")
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        offers = len(self.offers)
        for _ in range(5):
            self.backend.read(call_id)
        self.assertEqual(len(self.offers), offers, "the clock has not moved")
        self.now += 60
        self.backend.read(call_id)
        self.assertEqual(len(self.offers), offers + 1)

    def test_a_published_result_is_returned_and_the_prompt_is_dropped(self):
        self.warm_pod("sd-1-4")
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        self.publish(attempt="att-sd", receipt={"model_id": "sd-1-4"})
        result = self.backend.read(call_id)
        self.assertEqual(result["state"], "completed")
        self.assertEqual(base64.b64decode(result["png_base64"]), b"\x89PNG\r\n\x1a\nbody")
        record = json.loads((self.handoff / f"{call_id}.json").read_text())
        self.assertNotIn("request", record, "the prompt must not outlive its attempt")
        self.assertEqual(record["attempt_id"], "att-sd")
        # A per-attempt Job stays readable until its TTL, so a warm one must too:
        # a second read that answered 'unresolved' would strand a settled run.
        self.assertEqual(self.backend.read(call_id)["state"], "completed")

    def test_a_worker_that_records_a_failure_ends_the_attempt(self):
        # Without this the attempt only ends at its deadline, which the visitor
        # sees as a two-minute timeout rather than as a failure.
        self.warm_pod("sd-1-4")
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        (self.results / "att-sd").mkdir(parents=True)
        (self.results / "att-sd" / "failed.json").write_text('{"error_code": "worker_failed"}')
        self.assertEqual(self.backend.read(call_id), {"state": "failed"})

    def test_an_unreachable_worker_is_never_a_failure(self):
        self.warm_pod("sd-1-4")
        self.offer_error = OSError("connection refused")
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        self.now += 30
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})
        self.assertTrue((self.handoff / f"{call_id}.json").exists(),
                        "the request must survive so it can be offered again")

    def test_a_dead_warm_job_is_replaced_and_the_attempt_re_offered(self):
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        first = self.warm_job()["metadata"]["name"]
        self.client.set_status(first, succeeded=1)      # exited on its idle timer
        self.warm_pod("sd-1-4")
        self.now += 30
        self.assertEqual(self.backend.read(call_id), {"state": "unresolved"})
        live = [name for name in self.client.jobs
                if name.startswith("om-warm-") and name != first]
        self.assertEqual(len(live), 1, "a replacement worker, and only one")
        self.assertIn(first, self.client.jobs,
                      "the Job that died stays for its TTL so its logs can be read")

    def warm_names(self):
        return [name for name in self.client.jobs if name.startswith("om-warm-")]

    def test_a_worker_that_cannot_start_is_not_restarted_every_tick(self):
        # The first version created a replacement on every read, which churned a
        # pod slot every few seconds against a quota whose exhaustion once took
        # the tenant control plane down.
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        for _ in range(6):
            for name in self.warm_names():
                self.client.set_status(name, failed=1)
            self.now += WARM_RECHECK_SECONDS + 1
            self.client.now = self.now
            self.backend.read(call_id)
        self.assertLessEqual(len(self.warm_names()), WARM_MAX_STARTS,
                             "a failing image must not be restarted indefinitely")

    def test_a_worker_that_cannot_start_ends_the_attempt(self):
        # Reported as a failure rather than left to the deadline, which the
        # visitor reads as a seven-minute timeout with no reason.
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        for _ in range(WARM_MAX_STARTS + 2):
            for name in self.warm_names():
                self.client.set_status(name, failed=1)
            self.now += WARM_RETRY_SECONDS + 1
            self.client.now = self.now
            answer = self.backend.read(call_id)
            if answer["state"] == "failed":
                break
        self.assertEqual(answer, {"state": "failed"})

    def test_a_spawn_is_still_accepted_when_the_worker_is_known_broken(self):
        # Failing spawn raises DispatchUncertainError on the Node side, which
        # strands the run with no retry. A failure reported one tick later is
        # strictly better than an uncertainty reported seven minutes later.
        self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted("att-one"))
        for _ in range(WARM_MAX_STARTS):
            for name in self.warm_names():
                self.client.set_status(name, failed=1)
            self.now += WARM_RETRY_SECONDS + 1
            self.client.now = self.now
            self.backend.read(call_id_for("att-one"))
        second = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted("att-two"))
        self.assertEqual(second, call_id_for("att-two"), "spawn accepts rather than raising")
        self.now += WARM_RECHECK_SECONDS + 1
        self.assertEqual(self.backend.read(second), {"state": "failed"})

    def test_a_failed_warm_job_creation_leaves_nothing_addressable(self):
        self.client.fail_job_create = True
        with self.assertRaises(RuntimeError):
            self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        self.assertEqual(list(self.handoff.iterdir()), [],
                         "an orphaned request would be offered to a later worker")

    def test_cancel_asks_the_worker_to_stop_and_keeps_the_job(self):
        self.warm_pod("sd-1-4")
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        resident = self.warm_job()["metadata"]["name"]
        self.assertEqual(self.backend.cancel(call_id), {"cancel_requested": True})
        self.assertIn(resident, self.client.jobs,
                      "cancelling one attempt must not destroy the worker serving the next")
        self.assertFalse((self.handoff / f"{call_id}.json").exists())
        self.assertEqual(self.offers[-1][0], "http://10.1.2.3:8080/cancel")

    def test_stale_records_are_swept(self):
        import os
        call_id = self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted("att-old"))
        stale = self.now - HANDOFF_TTL_SECONDS - 60
        os.utime(self.handoff / f"{call_id}.json", (stale, stale))
        self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted("att-new"))
        self.assertFalse((self.handoff / f"{call_id}.json").exists(),
                         "caller data must not accumulate on the volume")

    def test_a_worker_can_only_read_pending_requests_never_rewrite_them(self):
        self.backend.spawn("sd-1-4", "sd14-warm", sd14_accepted())
        mounts = self.warm_job()["spec"]["template"]["spec"]["containers"][0]["volumeMounts"]
        handoff = next(mount for mount in mounts if mount["mountPath"] == "/handoff")
        self.assertTrue(handoff["readOnly"])


class JobLifetimeTests(unittest.TestCase):
    """A finished pod holds a quota slot, and a full pod quota does not merely
    reject new pods: its evaluation begins timing out, which took down the
    tenant control plane. So the Job's lifetime is deliberately much shorter
    than the result's."""

    def test_a_finished_job_is_reaped_long_before_its_result_expires(self):
        self.assertLess(JOB_TTL_SECONDS, RESULT_TTL_SECONDS)
        self.assertGreaterEqual(JOB_TTL_SECONDS, 300, "must outlast an in-flight poll")

    def test_the_spawned_job_carries_the_job_ttl_not_the_result_ttl(self):
        client = FakeClient()
        backend = KubernetesBackend(client, "oldmodels", TEMPLATES,
                                    results_root="/tmp", image_id="im-test", clock=lambda: NOW)
        backend.spawn("dcgan", "cpu-torch310", accepted())
        spec = list(client.jobs.values())[0]
        self.assertEqual(spec["spec"]["ttlSecondsAfterFinished"], JOB_TTL_SECONDS)


if __name__ == "__main__":
    unittest.main(verbosity=2)
