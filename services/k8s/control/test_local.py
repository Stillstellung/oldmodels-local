"""Local provider contracts. No daemon, models or external services required."""
import base64
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import registry
from backend import RESULT_TTL_SECONDS, call_id_for
from docker_backend import DockerBackend
from validation import Rejected, validate_spawn

TEMPLATES = json.loads((HERE / "docker-workers.json").read_text())
PROFILE = "kubernetes-ampere"
SOURCE = b"test fixture"
IMAGE = "sha256:" + "a"*64


def request(model, name, now):
    spec = registry.spec_for(model)
    preset = spec.presets[name]
    kind = preset["input_kind"]
    body = dict(model_id=model, seed=42, run_id="run-1", attempt_id="attempt-1",
                deadline_at=now + 45, accession_id=spec.accession_id, runtime_id=spec.runtime_for(PROFILE),
                preset_id=name, parameters=dict(preset["parameters"]), input={"kind": kind})
    if kind in {"text", "image_text"}:
        body["prompt"] = body["input"]["prompt"] = "a blue chair"
    if kind in {"image", "image_text"}:
        body["input"].update(source_image_sha256=hashlib.sha256(SOURCE).hexdigest(),
                             source_image_id="upload-00000000-0000-0000-0000-000000000001")
        body["source_image_base64"] = base64.b64encode(SOURCE).decode()
    return body


class Catalog(unittest.TestCase):
    def test_verified_mounts_match_every_deepdream_link(self):
        from tools.archive.fetch_models import manifest_for
        from services.workers.deepdream.stage import layout
        files = {entry["path"] for entry in manifest_for(["deepdream"])["entries"]}
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            layout(folder / "layout", folder / "deepdream")
            targets = {str(path.readlink().relative_to(folder))
                       for path in (folder / "layout").rglob("*") if path.is_symlink()}
            self.assertEqual(targets, files)

    def test_every_learned_model_has_bounded_verified_assets(self):
        from tools.archive.fetch_models import manifest_for
        for name in registry.MODELS:
            entries = manifest_for([name])["entries"]
            if name not in ("efros-leung", "image-quilting"):
                self.assertGreater(len(entries), 0, name)
            for item in entries:
                self.assertGreater(item["maximum_bytes"], 0)
                self.assertRegex(item["sha256"], "^[a-f0-9]{64}$")
                self.assertFalse(Path(item["path"]).is_absolute())
                self.assertNotIn("..", Path(item["path"]).parts)
                if item["url"] is not None:
                    self.assertTrue(item["url"].startswith("https://"))


    def test_all_defaults_have_a_worker_and_strict_admission(self):
        now = time.time()
        self.assertEqual({s.template for s in registry.SPECS.values()}, set(TEMPLATES))
        for model, spec in registry.SPECS.items():
            self.assertTrue((HERE.parents[2] / "deploy/docker" / f"worker-{spec.template}.Dockerfile").is_file())
            for name in spec.presets:
                with self.subTest(model=model, preset=name):
                    body = request(model, name, now)
                    accepted = validate_spawn(body, spec, PROFILE, now)
                    self.assertEqual(accepted["parameters"], body["parameters"])
                    body["parameters"]["unrecognized_parameter"] = True
                    with self.assertRaises(Rejected):
                        validate_spawn(body, spec, PROFILE, now)

    def test_experimental_gpu_needs_a_matching_profile_for_every_preset(self):
        now = time.time()
        for model in registry.EXPERIMENTAL:
            spec = registry.spec_for(model)
            for preset in spec.presets:
                with patch.dict("os.environ", {"OLD_MODELS_EXPERIMENTAL_GPU_MODELS": ""}):
                    pinned = request(model, preset, now)
                    self.assertNotIn("experimental_runtime", validate_spawn(pinned, spec, PROFILE, now))
                with patch.dict("os.environ", {"OLD_MODELS_EXPERIMENTAL_GPU_MODELS": model}):
                    with self.assertRaises(Rejected):
                        validate_spawn(pinned, spec, PROFILE, now)
                    local = request(model, preset, now)
                    actual = validate_spawn(local, spec, PROFILE, now)
                    self.assertEqual(actual["experimental_runtime"], model + "-local-gpu-v1")

    def test_image_mode_requires_bound_upload(self):
        model = "sdxl"
        spec = registry.spec_for(model)
        preset = next(k for k, v in spec.presets.items() if v["input_kind"] == "image_text")
        now = time.time()
        body = request(model, preset, now)
        body["source_image_base64"] = base64.b64encode(b"wrong").decode()
        with self.assertRaises(Rejected):
            validate_spawn(body, spec, PROFILE, now)


class Engine:
    def __init__(self):
        self.calls, self.running, self.identity = [], False, IMAGE

    def request(self, method, path, payload=None):
        self.calls.append((method, path))
        if method == "GET" and path.startswith("/images/"):
            return {"Id": self.identity}
        if method == "POST" and path.startswith("/containers/create?name=oldmodels-"):
            self.config = payload
            return {"Id": "b"*64}
        if method == "POST" and path.endswith("/start"):
            self.running = True
            return None
        if method == "GET" and path.startswith("/containers/oldmodels-"):
            return {"Id": "b"*64, "State": {"Running": self.running}, "Config": self.config}
        if method == "DELETE" and path.startswith("/containers/" + "b"*64):
            self.running = False
            return None
        raise AssertionError((method, path))


class DockerJobs(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.clock = time.time()
        self.client = Engine()
        self.backend = DockerBackend(TEMPLATES, "models", "results", results_root=folder.name,
                                     client=self.client, clock=lambda: self.clock)
        self.body = dict(model_id="draw", attempt_id="attempt-1", deadline_at=self.clock + 30)

    def launch(self):
        return self.backend.spawn("draw", "numpy-cpu", self.body)

    def test_isolated_launch_read_and_expire(self):
        call = self.launch()
        folder = self.backend.results_root / call
        self.assertEqual(self.launch(), call)
        self.assertEqual(len(self.client.calls), 3)
        self.assertEqual(self.backend.read(call), {"state": "unresolved"})
        self.assertEqual(json.loads((folder / "input/request.json").read_text()), self.body)
        config = self.client.config
        self.assertEqual(config["Image"], IMAGE)
        self.assertIn("MODAL_IMAGE_ID=im-"+"a"*64, config["Env"])
        self.assertEqual(config["User"], "65534:65534")
        host = config["HostConfig"]
        self.assertEqual(host["NetworkMode"], "none")
        self.assertTrue(host["ReadonlyRootfs"])
        self.assertNotIn("DeviceRequests", host)
        self.assertEqual(host["CapDrop"], ["ALL"])
        self.assertEqual([(m["Target"], m["ReadOnly"], m["VolumeOptions"].get("Subpath"))
                          for m in host["Mounts"]], [
            ("/request", True, f".docker-jobs/{call}/input"),
            ("/results", False, f".docker-jobs/{call}/output"),
            ("/opt/models", True, None)])
        path = folder / "output/attempt-1"
        path.mkdir()
        (path / "image.png").write_bytes(SOURCE)
        (path / "receipt.json").write_text('{"seed":42}')
        self.client.running = False
        result = self.backend.read(call)
        self.assertEqual(result["state"], "completed")
        self.assertEqual(result["receipt"], {"seed":42})
        self.assertFalse((folder / "input").exists())
        self.assertEqual(self.backend.read(call), result)
        self.clock += RESULT_TTL_SECONDS + 1
        self.backend.sweep()
        self.assertFalse(folder.exists())

    def test_reaper_cancels_expired_container(self):
        call = self.launch()
        self.clock += 31
        self.backend.sweep()
        self.assertFalse(self.client.running)
        self.assertEqual(self.backend.read(call), {"state": "failed"})

    def test_cannot_cancel_an_unrelated_container(self):
        call = self.launch()
        self.client.config["Labels"]["org.oldmodels.volume"] = "other"
        with self.assertRaises(ValueError):
            self.backend.cancel(call)
        self.assertTrue(self.client.running)

    def test_cannot_publish_symlink(self):
        call = self.launch()
        folder = self.backend.results_root / call / "output/attempt-1"
        folder.mkdir()
        (folder / "image.png").symlink_to(__file__)
        (folder / "receipt.json").write_text("{}")
        self.client.running = False
        self.assertEqual(self.backend.read(call), {"state": "failed"})

    def test_invalid_image_fails_before_create(self):
        self.client.identity = "oldmodels/latest"
        with self.assertRaises(RuntimeError):
            self.launch()
        self.assertEqual(len(self.client.calls), 1)
        self.assertFalse((self.backend.results_root / call_id_for("attempt-1")).exists())

    def test_gpu_image_mode_stages_source_separately(self):
        body = dict(self.body, model_id="sd-1-4", source_png=SOURCE)
        call = self.backend.spawn("sd-1-4", "sd14", body)
        folder = self.backend.results_root / call / "input"
        self.assertEqual((folder / "source.png").read_bytes(), SOURCE)
        self.assertNotIn("source_png", json.loads((folder / "request.json").read_text()))
        host = self.client.config["HostConfig"]
        self.assertEqual(host["DeviceRequests"][0]["Count"], 1)
        self.assertEqual(host["Mounts"][-1]["Target"], "/opt/archive")
        self.backend.cancel(call)
        self.assertFalse(self.client.running)
        self.assertFalse(folder.exists())

