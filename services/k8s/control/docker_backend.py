"""One network-isolated Docker Engine container per attempt.

Only this controller has access to the daemon. Workers see the read-only model
volume, the current request and their own output directory. Named volume
subpaths require Docker Engine API 1.45 or newer. This intentionally fails on
older engines instead of mounting another user's results.
"""
from __future__ import annotations

import http.client
import json
import logging
import os
from pathlib import Path
import re
import shutil
import secrets
import socket
from threading import Lock, Thread
from urllib.parse import quote
import time

from backend import CALL_ID, PublishedResults, RESULT_TTL_SECONDS, Unresolved, call_id_for
from validation import valid_id

LOG = logging.getLogger(__name__)


class _UnixConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect("/var/run/docker.sock")


class DockerEngine:
    def request(self, method, path, payload=None):
        conn = _UnixConnection("localhost", timeout=4)
        try:
            conn.request(method, "/v1.45" + path, body=None if payload is None else json.dumps(payload),
                         headers={"Content-Type": "application/json"})
            response = conn.getresponse()
            body = response.read(1024 * 1024)
            if response.status == 404 and method in {"GET", "DELETE"}:
                return None
            if not 200 <= response.status < 300:
                raise RuntimeError(f"Docker Engine returned status {response.status}")
            return json.loads(body) if body else {}
        finally:
            conn.close()


def _mount(volume, target, subpath="", readonly=True):
    options = {"NoCopy": True}
    if subpath:
        options["Subpath"] = subpath
    return {"Type": "volume", "Source": volume, "Target": target, "ReadOnly": readonly,
            "VolumeOptions": options}


class DockerBackend(PublishedResults):
    def __init__(self, templates, models_volume, results_volume,
                 results_root="/results", client=None, clock=time.time):
        self.templates = templates
        self.models_volume = models_volume
        self.results_volume = results_volume
        self.results_root = Path(results_root) / ".docker-jobs"
        self.results_root.mkdir(mode=0o700, exist_ok=True)
        self.client = client or DockerEngine()
        self.clock = clock
        self.lock = Lock()

    def _spec(self, call_id, spec):
        prefix = ".docker-jobs/" + call_id
        mounts = [_mount(self.results_volume, "/request", prefix + "/input"),
                  _mount(self.results_volume, "/results", prefix + "/output", False),
                  _mount(self.models_volume, spec.get("modelsRoot", "/opt/models"))]
        for target, subpath in spec.get("mounts", {}).items():
            mounts.append(_mount(self.models_volume, target, subpath))
        host = {"Mounts": mounts, "NetworkMode": "none", "ReadonlyRootfs": True,
                "Tmpfs": {"/tmp": "rw,nosuid,nodev,mode=1777,size=8g"},
                "CapDrop": ["ALL"], "SecurityOpt": ["no-new-privileges"],
                "PidsLimit": 512, "Memory": spec["memoryGiB"] * 1024**3, "NanoCpus": 2_000_000_000,
                "LogConfig": {"Type": "none"}}
        if spec.get("gpu"):
            host["DeviceRequests"] = [{"Driver": "nvidia", "Count": 1, "Capabilities": [["gpu"]]}]
        # Pin the *worker* image for both launch and provenance. A tag can
        # change between inspect and create. The controller's ID says nothing
        # about which image generated the result.
        image = self.client.request("GET", "/images/" + quote(spec["image"], safe="/:") + "/json")
        if not image or not re.fullmatch(r"sha256:[0-9a-f]{64}", image.get("Id", "")):
            raise RuntimeError("Local worker image missing or invalid")
        identity = "im-" + image["Id"].split(":")[1]
        return {"Image": image["Id"], "User": "65534:65534",
                "Labels": {"org.oldmodels.attempt": call_id, "org.oldmodels.volume": self.results_volume},
                "Env": [f"OLD_MODELS_IMAGE_ID={identity}", f"MODAL_IMAGE_ID={identity}",
                        *[f"{key}={value}" for key, value in spec.get("env", {}).items()]],
                "HostConfig": host}

    def _dir(self, call_id):
        if not CALL_ID.fullmatch(call_id):
            raise ValueError("Invalid call")
        return self.results_root / call_id

    def tokenize(self, model_id, template, prompt):
        # Tokenizers needing legacy dependencies run in their own offline
        # image, with CPU only. No web-exposed validator or GPU reservation.
        identity = secrets.token_hex(16)
        call_id = call_id_for(identity)
        deadline = self.clock() + 32
        spec = dict(self.templates[template], gpu=False)
        request = {"attempt_id": identity, "model_id": model_id, "prompt": prompt, "deadline_at": deadline}
        try:
            self._launch(model_id, spec, request, tokenize=True)
            while self.clock() < deadline:
                with self.lock:
                    if self._finish(call_id):
                        output = self._dir(call_id) / "output" / "tokens.json"
                        if output.is_symlink() or output.stat().st_size > 65536:
                            raise ValueError("Invalid tokenizer output")
                        return json.loads(output.read_text())
                time.sleep(0.25)
            raise TimeoutError("Tokenizer deadline expired")
        finally:
            self.cancel(call_id)
            shutil.rmtree(self._dir(call_id), ignore_errors=True)

    def spawn(self, model_id, template, accepted):
        return self._launch(model_id, self.templates[template], accepted)

    def _launch(self, model_id, spec, accepted, tokenize=False):
        attempt = accepted["attempt_id"]
        if not valid_id(attempt) or accepted["model_id"] != model_id:
            raise ValueError("Invalid attempt")
        call_id = call_id_for(attempt)
        folder = self._dir(call_id)
        with self.lock:
            if folder.exists():
                return call_id
            config = self._spec(call_id, spec)
            folder.mkdir(mode=0o700)
            payload = dict(accepted)
            source = payload.pop("source_png", None)
            inputs = folder / "input"
            outputs = folder / "output"
            inputs.mkdir(mode=0o700)
            outputs.mkdir(mode=0o700)
            (inputs / "request.json").write_text(json.dumps(payload))
            if source is not None:
                (inputs / "source.png").write_bytes(source)
            if os.geteuid() == 0:
                for path in [inputs, outputs, *inputs.iterdir()]:
                    os.chown(path, 65534, 65534)
            record = {"attempt": attempt, "deadline": accepted["deadline_at"]}
            (folder / "job.json").write_text(json.dumps(record))
            # A deterministic name also recovers an uncertain create after a crash.
            name = "oldmodels-" + call_id
            if tokenize:
                config["Entrypoint"] = ["python", "/app/services/k8s/worker/validate.py", "--once"]
            reply = self.client.request("POST", "/containers/create?name=" + name, config)
            if not re.fullmatch("[a-f0-9]{64}", reply.get("Id", "")):
                raise RuntimeError("Invalid container identity")
            self.client.request("POST", "/containers/" + reply["Id"] + "/start")
            return call_id

    def _finish(self, call_id, stop=False):
        folder = self._dir(call_id)
        meta = folder / "job.json"
        if not meta.is_file():
            return None
        record = json.loads(meta.read_text())
        if not valid_id(record["attempt"]) or call_id_for(record["attempt"]) != call_id:
            raise ValueError("Invalid job metadata")
        if (folder / "finished").exists():
            return record
        reply = self.client.request("GET", "/containers/oldmodels-" + call_id + "/json")
        if reply:
            labels = reply["Config"]["Labels"]
            if (labels.get("org.oldmodels.attempt") != call_id or
                    labels.get("org.oldmodels.volume") != self.results_volume or
                    not re.fullmatch("[a-f0-9]{64}", reply["Id"])):
                raise ValueError("Unexpected container")
            if not stop and self.clock() < record["deadline"] and reply["State"]["Running"]:
                return None
            self.client.request("DELETE", "/containers/" + reply["Id"] + "?force=1&v=1")
        shutil.rmtree(folder / "input", ignore_errors=True)
        (folder / "finished").touch()
        return record

    def read(self, call_id):
        with self.lock:
            try:
                record = self._finish(call_id)
            except (OSError, RuntimeError, http.client.HTTPException):
                return {"state": "unresolved"}
            if not record:
                return {"state": "unresolved"}
            directory = self._dir(call_id) / "output" / record["attempt"]
            try:
                return self._published(directory) or {"state": "failed"}
            except (OSError, ValueError, Unresolved):
                return {"state": "failed"}

    def cancel(self, call_id):
        with self.lock:
            self._finish(call_id, stop=True)
        return {"cancel_requested": True}

    def sweep(self):
        for folder in self.results_root.iterdir():
            if not CALL_ID.fullmatch(folder.name):
                continue
            with self.lock:
                self._finish(folder.name)
                if folder.stat().st_mtime < self.clock() - RESULT_TTL_SECONDS:
                    shutil.rmtree(folder)

    def start_reaper(self):
        def reap():
            while True:
                try:
                    self.sweep()
                except Exception:
                    LOG.warning("Local worker cleanup failed, retrying")
                time.sleep(15)
        Thread(target=reap, daemon=True).start()
