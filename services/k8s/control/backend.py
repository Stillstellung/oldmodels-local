"""Kubernetes executor: a Job per attempt, or a Job per model held warm.

Mirrors Modal's lifecycle deliberately, because the Node dispatcher's fencing
and uncertainty handling depend on it (services/providers/dispatcher.mjs):

  Function.spawn()  -> create a Job, return immediately
  FunctionCall id   -> a deterministic fc- id derived from the attempt
  call.get(timeout=0) -> a single non-blocking status read
  call.cancel()     -> delete the Job

Two invariants are load-bearing and easy to break.

`spawn` must be a pure accept. The Node client aborts after 20 s and turns any
failure into DispatchUncertainError, which strands the run and its lane until
the attempt deadline with no retry. So this creates the Job and returns; it
never waits for a pod, an image pull or a model load.

`read` must never invent a failure. A transient API error, an unscheduled pod
or a result not yet visible all return 'unresolved'. Reporting 'failed' loses
the run permanently, whereas 'unresolved' lets the attempt deadline settle it.

Warm templates change what produces the result, not how it is read. The results
volume was already the source of truth, so `read` still looks for image.png and
receipt.json under /results/<attempt_id>/ and the Job is still only the thing
that makes them appear. What changes is that the Job is per model rather than
per attempt, so the call-id-to-attempt mapping that used to be an annotation on
a per-attempt Job becomes a per-attempt file on the handoff volume, and the work
is offered to a process that is already running instead of to a container that
has to start. Spawn stays a pure accept: it writes the file, makes sure the warm
Job exists, and offers the work only if a pod is already there to take it. Every
read tick retries the offer, which is what removes the readiness race.

A warm Job rather than a Deployment, deliberately: a Deployment would restart
the pod that exited to give the GPU back, whereas a Job with
activeDeadlineSeconds lets Kubernetes enforce the absolute cap with no
cooperation from the worker or from this service.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import time
from pathlib import Path
from typing import Any

CALL_PREFIX = "fc-"
JOB_PREFIX = "om-"
WARM_PREFIX = "om-warm-"
ATTEMPT_ANNOTATION = "oldmodels.dev/attempt-id"
MODEL_ANNOTATION = "oldmodels.dev/model-id"
MODEL_LABEL = "oldmodels.dev/model"
WARM_LABEL = "oldmodels.dev/warm"
#: Matches the Node client's own caps (modal-http.mjs:45, modal_service.py:634).
MAX_PNG_BYTES = 4 * 1024 * 1024
MAX_RECEIPT_BYTES = 512 * 1024
#: Results older than this are treated as absent, as the Modal volume janitor does.
#: How long a generated result stays readable on the volume, matching the hosted
#: volume janitor.
RESULT_TTL_SECONDS = 86400
#: How long a finished Job, and therefore its pod, is left in place. This was
#: RESULT_TTL_SECONDS, which conflated two unrelated things and had a real cost:
#: a pod slot is scarce under a namespace quota, so a day of finished workers
#: filled a 40-pod tenant, and once the quota was full its evaluation began
#: timing out, which took down the tenant control plane. The result files are on
#: the volume and outlive the pod, so this only has to outlast an in-flight poll
#: plus enough time to read logs after a failure.
JOB_TTL_SECONDS = int(os.environ.get("OLD_MODELS_JOB_TTL_SECONDS", "900"))
#: How long a finished warm Job is kept. Shorter than a worker Job's because
#: nothing is ever read from it: the interesting failures are in the pod's logs
#: for a few minutes, and each one holds a pod slot under the namespace quota.
WARM_JOB_TTL_SECONDS = 300
#: How far behind the worker's own absolute timer the Job deadline sits. The
#: worker stops accepting at its own cap and leaves once free; this is the
#: backstop for a hang, so it has to allow the longest attempt to finish first.
WARM_DEADLINE_GRACE_SECONDS = 420
#: A handoff record holds the caller's prompt until the attempt reaches a
#: terminal state, so it can be re-offered if the warm pod dies mid-attempt.
#: Swept at this age as a backstop; an attempt deadline is at most 300 s.
HANDOFF_TTL_SECONDS = JOB_TTL_SECONDS
#: Where the handoff records live on the results volume. A subdirectory rather
#: than a second claim, so the control service can be given write access to
#: exactly this and nothing else while /results stays read-only to it.
HANDOFF_SUBPATH = ".handoff"
#: A call id is derived from a SHA-256, so this is exact rather than defensive.
#: It is also what keeps a call id from naming a file outside the handoff root.
CALL_ID = re.compile(r"fc-[0-9a-f]{32}")
#: How often a read re-checks the warm Job and re-offers the work.
#: dispatcher.tick() runs inside every authenticated poll and the browser polls
#: every couple of seconds, so without this one run would list Jobs and post to
#: the worker several times a second. The offer is idempotent, so this costs
#: nothing but chatter; the ticker's own 30 s cadence is the real floor.
WARM_RECHECK_SECONDS = 5.0
#: How many times a warm worker may fail to start before its attempts are called
#: failed. A worker that exits on startup is not a slow one: the first version of
#: this recreated the Job on every read tick, which churned a pod slot every few
#: seconds against a quota whose exhaustion once took the tenant control plane
#: down, and still surfaced to the visitor as a timeout seven minutes later.
WARM_MAX_STARTS = 3
#: Long enough that a failing image cannot be restarted faster than it fails.
WARM_RETRY_SECONDS = 20.0


def _post_json(url: str, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
    """One short request to a warm pod. Plain HTTP on the pod network, which the
    NetworkPolicy confines to this one hop; the body carries a call id and a
    shared token, never caller data."""
    import urllib.request
    body = json.dumps(payload).encode()
    request = urllib.request.Request(url, data=body, method="POST",
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read(65536))


def _slug(model_id: str) -> str:
    """Model ids are already Kubernetes-shaped, but a name that fails validation
    would only surface as a spawn failure the dispatcher calls uncertain."""
    return re.sub(r"[^a-z0-9-]", "-", model_id.lower())[:40].strip("-") or "model"


def call_id_for(attempt_id: str) -> str:
    return CALL_PREFIX + hashlib.sha256(attempt_id.encode()).hexdigest()[:32]


def job_name_for(call_id: str) -> str:
    if not call_id.startswith(CALL_PREFIX):
        raise ValueError("Invalid call id")
    return JOB_PREFIX + call_id[len(CALL_PREFIX):]


class Unresolved(Exception):
    """Nothing conclusive is known yet. Never a terminal state."""


class WarmUnavailable(Exception):
    """The worker for this model cannot start. Terminal, and rare enough to be
    worth distinguishing: it means an image or a template is broken, not that a
    generation is slow."""


class PublishedResults:
    """Bounded private result decoding used by both execution drivers."""
    def _result_or(self, call_id: str, attempt_id: str | None, fallback: dict[str, Any]) -> dict[str, Any]:
        """Serve a published result if there is one, otherwise the caller's verdict.

        The fallback is what makes this correct in both directions. For a
        succeeded Job the caller passes 'unresolved', so a result that is not yet
        visible is polled again rather than lost. For a terminally failed Job the
        caller passes 'failed', and the absence of a result is conclusive: keeping
        it 'unresolved' would pin the dispatch lane until the attempt deadline.
        """
        if not attempt_id:
            return fallback
        try:
            payload = self._read_result(attempt_id)
        except Exception:
            return fallback
        return payload if payload is not None else fallback

    def _read_result(self, attempt_id: str) -> dict[str, Any] | None:
        return self._published(self.results_root / attempt_id)

    def _published(self, directory: Path) -> dict[str, Any] | None:
        image, receipt = directory / "image.png", directory / "receipt.json"
        if any(p.is_symlink() for p in (directory, image, receipt)) or not directory.is_dir():
            raise Unresolved("result directory not present yet")
        if directory.stat().st_mtime <= self.clock() - RESULT_TTL_SECONDS:
            return None
        if not receipt.is_file():
            raise Unresolved("result not fully published yet")
        if receipt.stat().st_size > MAX_RECEIPT_BYTES:
            return None
        parsed = json.loads(receipt.read_text())
        # A policy rejection publishes a receipt and no image, and it is
        # terminal. Requiring both files first left it unresolved until the
        # attempt deadline, so the visitor saw a timeout instead of the reason.
        if parsed.get("error_code") == "policy_blocked":
            return {"state": "failed", "error_code": "policy_blocked"}
        if not image.is_file():
            raise Unresolved("result not fully published yet")
        if image.stat().st_size > MAX_PNG_BYTES:
            return None
        return {"state": "completed",
                "png_base64": base64.b64encode(image.read_bytes()).decode(),
                "receipt": parsed}


class KubernetesBackend(PublishedResults):
    def __init__(self, client, namespace: str, templates: dict[str, Any],
                 results_root: str = "/results", image_id: str | None = None,
                 clock=time.time, handoff_root: str = "/handoff",
                 worker_token: str = "", warm_port: int = 8080,
                 warm_idle_seconds: int = 300, warm_max_seconds: int = 900,
                 post=_post_json, offer_timeout: float = 3.0) -> None:
        self.client = client
        self.namespace = namespace
        self.templates = templates
        self.results_root = Path(results_root)
        self.image_id = image_id or os.environ.get("OLD_MODELS_IMAGE_ID", "")
        self.clock = clock
        self.handoff_root = Path(handoff_root)
        self.worker_token = worker_token
        self.warm_port = warm_port
        self.warm_idle_seconds = warm_idle_seconds
        self.warm_max_seconds = warm_max_seconds
        self.post = post
        # Short on purpose. Spawn must answer inside 20 s and the offer is only
        # an optimisation: the read ticks retry it.
        self.offer_timeout = offer_timeout
        self._offered: dict[str, float] = {}

    # -- spawn ---------------------------------------------------------------
    def spawn(self, model_id: str, template: str, accepted: dict[str, Any]) -> str:
        """Create the Job and return its call id. Must not block on the pod."""
        spec = self.templates.get(template)
        if spec is None:
            raise KeyError(f"No worker template named {template}")
        if not spec.get("command"):
            # Relying on the image's ENTRYPOINT means a build mistake surfaces as
            # a container that exits 0 having done nothing, which the dispatcher
            # can only report as a timeout two minutes later.
            raise KeyError(f"Worker template {template} declares no command")
        attempt_id = accepted["attempt_id"]
        call_id = call_id_for(attempt_id)
        name = job_name_for(call_id)
        if spec.get("warm"):
            return self._spawn_warm(call_id, model_id, template, spec, accepted)
        if spec.get("gpu"):
            # The card is `sharing-strategy: none`, so a warm worker holding it
            # would leave this Job Pending until its own deadline expired.
            self._evict_warm(keep=None)

        # The Job spec names its inputs but never contains the prompt or image.
        # Kubernetes limits each Secret to 1 MiB. Project bounded chunks for
        # larger uploads (up to 4 MiB on SDXL) into one private request mount.
        payload = dict(accepted)
        source = payload.pop("source_png", None)
        parts = {name: {"request.json": base64.b64encode(json.dumps(payload).encode()).decode()}}
        if source is not None:
            chunk = 768 * 1024
            for offset in range(0, len(source), chunk):
                index = offset // chunk
                secret = name if index == 0 else f"{name}-part-{index}"
                key = "source.png" if index == 0 else f"source.png.{index}"
                parts.setdefault(secret, {})[key] = base64.b64encode(source[offset:offset + chunk]).decode()

        job = self._job(name, model_id, template, spec, attempt_id, accepted)
        volumes = job["spec"]["template"]["spec"]["volumes"]
        if len(parts) > 1:
            volumes[0] = {"name": "request", "projected": {
                "sources": [{"secret": {"name": part}} for part in parts]}}
        # A pod cannot start until every required Secret is available. Create
        # the owner first, so TTL deletion also collects the private inputs.
        uid = self.client.create_job(self.namespace, job)
        owner = {"apiVersion": "batch/v1", "kind": "Job", "name": name, "uid": uid}
        try:
            for part, data in parts.items():
                self.client.create_secret(self.namespace, {
                    "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
                    "metadata": {"name": part, "labels": self._labels(model_id),
                                 "ownerReferences": [owner]},
                    "data": data,
                })
        except Exception:
            self.client.delete_job(self.namespace, name)
            raise
        return call_id

    def _labels(self, model_id: str) -> dict[str, str]:
        return {
            "app.kubernetes.io/name": "oldmodels",
            # The chart's deny-all egress NetworkPolicy selects on this, so a
            # worker pod gets no network at all, matching block_network=True.
            "app.kubernetes.io/component": "worker",
            "oldmodels.dev/model": model_id,
        }

    def _job(self, name: str, model_id: str, template: str, spec: dict[str, Any],
             attempt_id: str, accepted: dict[str, Any]) -> dict[str, Any]:
        deadline = accepted["deadline_at"]
        remaining = max(1, int(deadline - self.clock()))
        limits = dict(spec.get("limits", {}))
        if spec.get("gpu"):
            limits["nvidia.com/gpu"] = 1
        env = [
            {"name": "OLD_MODELS_ATTEMPT_ID", "value": attempt_id},
            {"name": "OLD_MODELS_RESULTS_DIR", "value": f"/results/{attempt_id}"},
            {"name": "OLD_MODELS_REQUEST_FILE", "value": "/request/request.json"},
            # Provider image identity for the receipt. Derived from the OCI digest
            # by the chart, in the shape the verifiers already accept.
            {"name": "OLD_MODELS_IMAGE_ID", "value": self.image_id},
            {"name": "MODAL_IMAGE_ID", "value": self.image_id},
        ]
        env.extend(spec.get("env", []))
        return {
            "apiVersion": "batch/v1", "kind": "Job",
            "metadata": {
                "name": name,
                "labels": self._labels(model_id),
                "annotations": {ATTEMPT_ANNOTATION: attempt_id, MODEL_ANNOTATION: model_id},
            },
            "spec": {
                # One attempt, no retries: the dispatcher requires max_attempts == 1
                # and a provider-side retry would double-charge and double-generate.
                "backoffLimit": 0,
                "activeDeadlineSeconds": remaining,
                "ttlSecondsAfterFinished": JOB_TTL_SECONDS,
                "template": {
                    "metadata": {"labels": self._labels(model_id)},
                    "spec": {
                        "restartPolicy": "Never",
                        # A worker must not be able to talk to the API server.
                        "automountServiceAccountToken": False,
                        "runtimeClassName": spec.get("runtimeClassName") if spec.get("gpu") else None,
                        # Placement belongs to the chart. A cluster that mixes
                        # architectures or GPU and CPU nodes would otherwise
                        # schedule a worker where its image cannot run.
                        "nodeSelector": spec.get("nodeSelector") or None,
                        "tolerations": spec.get("tolerations") or None,
                        "securityContext": {
                            "runAsNonRoot": True, "runAsUser": 65534, "runAsGroup": 65534,
                            "fsGroup": 65534, "seccompProfile": {"type": "RuntimeDefault"},
                        },
                        "containers": [{
                            "name": "worker",
                            "image": spec["image"],
                            # A mutable tag needs Always, or the kubelet keeps
                            # serving whatever it cached and a rebuilt worker is
                            # silently ignored. The chart supplies this.
                            "imagePullPolicy": spec.get("pullPolicy", "IfNotPresent"),
                            "command": spec.get("command"),
                            "args": spec.get("args"),
                            "env": env,
                            "resources": {"limits": limits, "requests": spec.get("requests", {})},
                            "securityContext": {
                                "allowPrivilegeEscalation": False,
                                "readOnlyRootFilesystem": True,
                                "capabilities": {"drop": ["ALL"]},
                            },
                            "volumeMounts": [
                                {"name": "request", "mountPath": "/request", "readOnly": True},
                                {"name": "results", "mountPath": "/results"},
                                {"name": "models", "mountPath": spec.get("modelsRoot", "/opt/models"), "readOnly": True},
                                {"name": "scratch", "mountPath": "/tmp"},
                                # Where a worker expects its weights inside its
                                # own staged tree rather than under /opt/models.
                                # VQGAN resolves every artifact relative to one
                                # stage root and refuses anything outside it, so
                                # the archive is mounted into that root.
                                *spec.get("extraMounts", []),
                            ],
                        }],
                        "volumes": [
                            {"name": "request", "secret": {"secretName": name}},
                            {"name": "results", "persistentVolumeClaim": {"claimName": spec["resultsClaim"]}},
                            {"name": "models", "persistentVolumeClaim": {"claimName": spec["modelsClaim"], "readOnly": True}},
                            {"name": "scratch", "emptyDir": {"sizeLimit": spec.get("scratchSize", "8Gi")}},
                        ],
                    },
                },
            },
        }

    # -- warm workers --------------------------------------------------------
    def _spawn_warm(self, call_id: str, model_id: str, template: str,
                    spec: dict[str, Any], accepted: dict[str, Any]) -> str:
        """Accept the attempt without waiting for anything.

        Three cheap steps: record the request, make sure a warm Job exists, and
        offer the work if a pod is already up. The offer is best effort because
        the Node client aborts spawn after 20 s and turns any failure into an
        unrecoverable uncertainty; every read tick retries it.
        """
        self._sweep_handoff()
        self._write_handoff(call_id, model_id, template, accepted)
        try:
            self._ensure_warm(model_id, template, spec)
        except WarmUnavailable:
            # Accept anyway and let read report it. Failing spawn raises
            # DispatchUncertainError on the Node side, which strands the run
            # until its deadline with no retry, so a known failure reported one
            # tick later beats an unknown one reported in seven minutes.
            pass
        except Exception:
            # Leave nothing addressable behind, exactly as the Job path does.
            self._delete_handoff(call_id)
            raise
        self._offered[call_id] = self.clock()
        self._offer(call_id, model_id)
        return call_id

    def _warm_selector(self, model_id: str | None = None) -> str:
        selector = f"{WARM_LABEL}=true"
        return selector if model_id is None else f"{selector},{MODEL_LABEL}={model_id}"

    def _evict_warm(self, keep: str | None) -> None:
        """Delete every warm Job except the ones for `keep`.

        The card is `sharing-strategy: none`, so a warm worker holding it would
        leave any other GPU pod Pending until its own deadline expired.
        """
        for job in self.client.list_jobs(self.namespace, self._warm_selector()):
            labels = job.get("labels") or {}
            if keep is None or labels.get(MODEL_LABEL) != keep:
                self.client.delete_job(self.namespace, job["name"])

    def _ensure_warm(self, model_id: str, template: str, spec: dict[str, Any]) -> str | None:
        """The live warm Job for this model, starting one if there is none.

        Returns None while backing off from a worker that keeps failing to
        start, which leaves the attempt unresolved for another tick rather than
        starting a fourth doomed pod.
        """
        live, failures, newest = None, 0, 0.0
        for job in self.client.list_jobs(self.namespace, self._warm_selector()):
            labels = job.get("labels") or {}
            if labels.get(MODEL_LABEL) != model_id:
                # One resident GPU model. A request for another costs exactly
                # what every request costs today.
                self.client.delete_job(self.namespace, job["name"])
                continue
            newest = max(newest, job.get("created_at") or 0.0)
            if job.get("failed"):
                failures += 1
            elif not job.get("succeeded"):
                live = job
        if live is not None:
            return live["name"]
        # The Job TTL windows this: only recent failures are still listed.
        if failures >= WARM_MAX_STARTS:
            raise WarmUnavailable(
                f"{model_id} worker failed to start {failures} times in a row")
        if failures and self.clock() - newest < WARM_RETRY_SECONDS:
            return None
        # Named for the model and a fresh suffix, not for the attempt. A
        # timestamp is not enough: a warm Job that has just exited stays around
        # for its TTL so its logs can be read, and a replacement created in the
        # same second would collide with it.
        name = f"{WARM_PREFIX}{_slug(model_id)}-{secrets.token_hex(4)}"
        self.client.create_job(self.namespace, self._warm_job(name, model_id, template, spec))
        return name

    def _warm_address(self, model_id: str) -> str | None:
        try:
            pods = self.client.list_pods(self.namespace, self._warm_selector(model_id))
        except Exception:
            return None
        for pod in pods:
            if pod.get("ready") and pod.get("ip"):
                return f"{pod['ip']}:{self.warm_port}"
        return None

    def _offer(self, call_id: str, model_id: str) -> str | None:
        """Hand one attempt to a warm pod. Never raises: an unreachable worker is
        indistinguishable from one that has not started, and both are retried."""
        address = self._warm_address(model_id)
        if address is None:
            return None
        try:
            reply = self.post(f"http://{address}/attempt",
                              {"token": self.worker_token, "call_id": call_id},
                              self.offer_timeout)
        except Exception:
            return None
        state = reply.get("state") if isinstance(reply, dict) else None
        return state if isinstance(state, str) else None

    def _warm_job(self, name: str, model_id: str, template: str,
                  spec: dict[str, Any]) -> dict[str, Any]:
        command = spec.get("warmCommand") or spec.get("command")
        limits = dict(spec.get("limits", {}))
        if spec.get("gpu"):
            limits["nvidia.com/gpu"] = 1
        labels = dict(self._labels(model_id), **{WARM_LABEL: "true"})
        env = [
            {"name": "OLD_MODELS_MODEL_ID", "value": model_id},
            {"name": "OLD_MODELS_WARM_PORT", "value": str(self.warm_port)},
            {"name": "OLD_MODELS_WORKER_TOKEN", "value": self.worker_token},
            {"name": "OLD_MODELS_WARM_IDLE_SECONDS", "value": str(self.warm_idle_seconds)},
            {"name": "OLD_MODELS_WARM_MAX_SECONDS", "value": str(self.warm_max_seconds)},
            {"name": "OLD_MODELS_HANDOFF_DIR", "value": "/handoff"},
            {"name": "OLD_MODELS_IMAGE_ID", "value": self.image_id},
            {"name": "MODAL_IMAGE_ID", "value": self.image_id},
        ]
        env.extend(spec.get("env", []))
        return {
            "apiVersion": "batch/v1", "kind": "Job",
            "metadata": {"name": name, "labels": labels,
                         "annotations": {MODEL_ANNOTATION: model_id}},
            "spec": {
                "backoffLimit": 0,
                # The absolute cap the operator asked for, enforced by Kubernetes
                # rather than by the worker agreeing to stop. The grace is so a
                # normal attempt in flight at the cap still finishes.
                "activeDeadlineSeconds": int(self.warm_max_seconds) + WARM_DEADLINE_GRACE_SECONDS,
                "ttlSecondsAfterFinished": WARM_JOB_TTL_SECONDS,
                "template": {
                    "metadata": {"labels": labels},
                    "spec": {
                        "restartPolicy": "Never",
                        "automountServiceAccountToken": False,
                        "runtimeClassName": spec.get("runtimeClassName") if spec.get("gpu") else None,
                        # Placement belongs to the chart. A cluster that mixes
                        # architectures or GPU and CPU nodes would otherwise
                        # schedule a worker where its image cannot run.
                        "nodeSelector": spec.get("nodeSelector") or None,
                        "tolerations": spec.get("tolerations") or None,
                        "securityContext": {
                            "runAsNonRoot": True, "runAsUser": 65534, "runAsGroup": 65534,
                            "fsGroup": 65534, "seccompProfile": {"type": "RuntimeDefault"},
                        },
                        "containers": [{
                            "name": "worker",
                            "image": spec["image"],
                            "imagePullPolicy": spec.get("pullPolicy", "IfNotPresent"),
                            "command": command,
                            "args": spec.get("args"),
                            "env": env,
                            "ports": [{"name": "warm", "containerPort": self.warm_port}],
                            # Readiness is what _warm_address selects on, and
                            # it means the process is up rather than that the
                            # model is in. That is deliberate: an attempt
                            # offered during the load waits on it inside the
                            # worker, which is a second sooner than waiting for
                            # the next read tick would be.
                            "readinessProbe": {
                                "httpGet": {"path": "/healthz", "port": self.warm_port},
                                "periodSeconds": 2, "failureThreshold": 3,
                            },
                            "resources": {"limits": limits, "requests": spec.get("requests", {})},
                            "securityContext": {
                                "allowPrivilegeEscalation": False,
                                "readOnlyRootFilesystem": True,
                                "capabilities": {"drop": ["ALL"]},
                            },
                            "volumeMounts": [
                                # The same claim, mounted twice: results are
                                # written, requests are only read. A worker that
                                # could rewrite a pending request could put words
                                # in another visitor's mouth.
                                {"name": "results", "mountPath": "/handoff",
                                 "subPath": HANDOFF_SUBPATH, "readOnly": True},
                                {"name": "results", "mountPath": "/results"},
                                {"name": "models", "mountPath": spec.get("modelsRoot", "/opt/models"), "readOnly": True},
                                {"name": "scratch", "mountPath": "/tmp"},
                                *spec.get("extraMounts", []),
                            ],
                        }],
                        "volumes": [
                            {"name": "results", "persistentVolumeClaim": {"claimName": spec["resultsClaim"]}},
                            {"name": "models", "persistentVolumeClaim": {"claimName": spec["modelsClaim"], "readOnly": True}},
                            {"name": "scratch", "emptyDir": {"sizeLimit": spec.get("scratchSize", "8Gi")}},
                        ],
                    },
                },
            },
        }

    # -- the handoff record --------------------------------------------------
    def _handoff_path(self, call_id: str) -> Path:
        if CALL_ID.fullmatch(call_id) is None:
            raise ValueError("Invalid call id")
        return self.handoff_root / f"{call_id}.json"

    def _write_handoff(self, call_id: str, model_id: str, template: str,
                       accepted: dict[str, Any]) -> None:
        """The per-attempt record. It replaces both things the per-attempt Job
        used to provide: the call-id-to-attempt mapping that lived in an
        annotation, and the request that lived in a mounted Secret.

        It is a file rather than an API object because the caller's prompt is in
        it. The handoff volume is mounted read-only by workers and writable only
        here, and the record is removed as soon as the attempt is terminal.
        """
        payload = dict(accepted)
        source = payload.pop("source_png", None)
        record = {"attempt_id": accepted["attempt_id"], "model_id": model_id,
                  "template": template, "created_at": self.clock(), "request": payload}
        if source is not None:
            record["source_png_base64"] = base64.b64encode(source).decode()
        path = self._handoff_path(call_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".partial")
        temporary.write_text(json.dumps(record))
        os.chmod(temporary, 0o640)
        # Renamed into place so a worker never reads a half-written record.
        os.replace(temporary, path)

    def _read_handoff(self, call_id: str) -> dict[str, Any] | None:
        try:
            return json.loads(self._handoff_path(call_id).read_text())
        except (OSError, ValueError):
            return None

    def _finish_handoff(self, call_id: str, record: dict[str, Any]) -> None:
        """Drop the caller's data but keep the mapping.

        Deleting the record outright would make a warm attempt less re-readable
        than a per-attempt Job, whose annotation survives until its TTL: a second
        read of a settled attempt would find nothing and answer 'unresolved'.
        So the prompt goes the moment the attempt is terminal and the rest stays
        until the sweep.
        """
        self._offered.pop(call_id, None)
        if "request" not in record and "source_png_base64" not in record:
            return
        stub = {key: value for key, value in record.items()
                if key not in ("request", "source_png_base64")}
        try:
            path = self._handoff_path(call_id)
            temporary = path.with_suffix(".partial")
            temporary.write_text(json.dumps(stub))
            os.chmod(temporary, 0o640)
            os.replace(temporary, path)
        except (OSError, ValueError):
            pass

    def _delete_handoff(self, call_id: str) -> None:
        self._offered.pop(call_id, None)
        try:
            self._handoff_path(call_id).unlink(missing_ok=True)
        except (OSError, ValueError):
            pass

    def _sweep_handoff(self) -> None:
        """Caller data must not accumulate. An attempt deadline is at most 300 s,
        so anything this old is finished whatever its outcome was."""
        cutoff = self.clock() - HANDOFF_TTL_SECONDS
        try:
            entries = list(os.scandir(self.handoff_root))
        except OSError:
            return
        for entry in entries:
            try:
                if entry.is_file() and entry.stat().st_mtime < cutoff:
                    os.unlink(entry.path)
            except OSError:
                pass

    def _read_warm(self, call_id: str, record: dict[str, Any]) -> dict[str, Any]:
        attempt_id = record.get("attempt_id")
        if not isinstance(attempt_id, str):
            return {"state": "unresolved"}
        try:
            published = self._read_result(attempt_id)
        except Exception:
            published = None
        if published is not None:
            self._finish_handoff(call_id, record)
            return published
        failure = self.results_root / attempt_id / "failed.json"
        if failure.is_file():
            # The worker recorded a terminal failure. Without this the attempt
            # would only end at its deadline, which the visitor sees as a
            # two-minute timeout rather than as a failure.
            self._finish_handoff(call_id, record)
            return {"state": "failed"}
        if "request" not in record:
            # Already settled once. The result is gone or expired, and there is
            # nothing left to offer, so this can never resolve.
            return {"state": "unresolved"}
        spec = self.templates.get(record.get("template"))
        if spec is None:
            return {"state": "unresolved"}
        now = self.clock()
        if now - self._offered.get(call_id, 0.0) < WARM_RECHECK_SECONDS:
            return {"state": "unresolved"}
        self._offered[call_id] = now
        try:
            self._ensure_warm(record["model_id"], record["template"], spec)
        except WarmUnavailable:
            self._finish_handoff(call_id, record)
            return {"state": "failed"}
        except Exception:
            # An unreachable API server is not a failed attempt.
            return {"state": "unresolved"}
        self._offer(call_id, record["model_id"])
        return {"state": "unresolved"}

    # -- read ----------------------------------------------------------------
    def read(self, call_id: str) -> dict[str, Any]:
        """A single non-blocking status read. Only a terminal Job failure with no
        result may report 'failed'; everything else is 'unresolved'."""
        try:
            name = job_name_for(call_id)
        except ValueError:
            return {"state": "unresolved"}
        record = self._read_handoff(call_id)
        if record is not None:
            return self._read_warm(call_id, record)
        try:
            job = self.client.read_job(self.namespace, name)
        except Exception:
            return {"state": "unresolved"}
        if job is None:
            # A deleted or TTL-collected Job may still have a readable result.
            return self._result_or(call_id, None, {"state": "unresolved"})

        attempt_id = (job.get("metadata", {}).get("annotations") or {}).get(ATTEMPT_ANNOTATION)
        status = job.get("status") or {}
        if status.get("succeeded"):
            return self._result_or(call_id, attempt_id, {"state": "unresolved"})
        if status.get("failed"):
            # The result is checked first: a worker that published output and then
            # exited non-zero has still produced a verifiable attempt.
            return self._result_or(call_id, attempt_id, {"state": "failed"})
        return {"state": "unresolved"}

    # -- cancel --------------------------------------------------------------
    def cancel(self, call_id: str) -> dict[str, Any]:
        name = job_name_for(call_id)
        record = self._read_handoff(call_id)
        if record is not None:
            # A warm worker survives its attempts, so cancelling one means asking
            # it to stop rather than deleting the Job that would serve the next.
            self._delete_handoff(call_id)
            try:
                address = self._warm_address(record.get("model_id", ""))
                if address:
                    self.post(f"http://{address}/cancel",
                              {"token": self.worker_token, "call_id": call_id}, self.offer_timeout)
            except Exception:
                pass
            return {"cancel_requested": True}
        # Background propagation removes the pod; acknowledgement is not proof
        # that compute stopped, which the dispatcher already assumes.
        for delete in (self.client.delete_job, self.client.delete_secret):
            try:
                delete(self.namespace, name)
            except Exception:
                pass
        return {"cancel_requested": True}
