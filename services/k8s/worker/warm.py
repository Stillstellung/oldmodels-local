"""Warm worker: one model, held in memory, serving attempt after attempt.

Why this exists, measured in the cluster on 2026-09-11. A Stable Diffusion run
cost 58.6 s: 1 s to schedule the pod, 9.2 s to import torch and open a CUDA
context, 39.1 s to read, hash and instantiate the model, and 9.0 s of actual
inference. Kubernetes was not the expense. Reloading a model the previous run
already had in memory was, and the hosted design only paid it because Modal
kept a container for 15 s.

So the Job stops being per attempt and becomes per model. This process holds
the model, and the control service posts attempts to it.

Two timers bound what that costs, because the GPU is `sharing-strategy: none`
and a warm worker holds the whole card while idle:

  * idle, after which it exits so the card comes back;
  * absolute, after which it stops accepting and exits as soon as it is free,
    so a steady stream of requests cannot hold the card indefinitely.

The Job's own activeDeadlineSeconds sits behind both as the backstop that needs
no cooperation from this process. It is deliberately later than the absolute
timer: it is there for a hang, not for the normal case.

Contract with the control service:
  POST /attempt  {"token", "call_id"}  -> {"state": ...}   idempotent per call
  POST /cancel   {"token", "call_id"}  -> {"cancelled": bool}
  GET  /healthz                        -> readiness, and nothing else

The caller's prompt travels in a file on the handoff volume rather than in the
POST body or in any API object, which is the property the per-attempt Secret
gave and this has to keep. It is read once, into memory, and the control
service truncates the file as soon as this replies "accepted".
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent))

import entry  # noqa: E402  (installs the modal shim on import)
import modal_shim  # noqa: E402

MODEL_ID = os.environ.get("OLD_MODELS_MODEL_ID", "")
PORT = int(os.environ.get("OLD_MODELS_WARM_PORT", "8080"))
TOKEN = os.environ.get("OLD_MODELS_WORKER_TOKEN", "")
IDLE_SECONDS = float(os.environ.get("OLD_MODELS_WARM_IDLE_SECONDS", "300"))
MAX_SECONDS = float(os.environ.get("OLD_MODELS_WARM_MAX_SECONDS", "900"))
HANDOFF_DIR = Path(os.environ.get("OLD_MODELS_HANDOFF_DIR", "/handoff"))
RESULTS_ROOT = Path(os.environ.get("OLD_MODELS_RESULTS_ROOT", "/results"))
SCRATCH = Path(os.environ.get("OLD_MODELS_WARM_SCRATCH", "/tmp"))
#: Names under the scratch directory that survive an attempt. Everything else a
#: model leaves behind is removed, because /tmp is no longer fresh per attempt
#: and several wrappers write fixed filenames into it.
KEEP = {name for name in os.environ.get("OLD_MODELS_WARM_KEEP", "").split(",") if name}
MAX_HANDOFF_BYTES = 8 * 1024 * 1024
#: Exact, because a call id is derived from a SHA-256 by the control service.
#: This is also what stops a call id naming a file outside the handoff root.
CALL_ID = re.compile(r"fc-[0-9a-f]{32}")


def _log(message: str) -> None:
    """stderr only, and never the caller's data: the pod's logs are not private."""
    print(f"warm[{MODEL_ID}] {message}", file=sys.stderr, flush=True)


class Worker:
    """The model and the one attempt it may be running. One GPU, one at a time."""

    def __init__(self, model_id: str, clock=time.monotonic) -> None:
        self.model_id = model_id
        self.clock = clock
        self.started = clock()
        self.last_active = clock()
        self.lock = threading.Lock()
        # The resident child speaks one request at a time down a pipe, so the
        # pre-load and the first attempt must not overlap. Separate from the
        # state lock, which is only ever held for a moment.
        self.model_lock = threading.Lock()
        self.attempts: dict[str, str] = {}      # call_id -> state
        self.running: str | None = None         # call_id
        self.closing = False
        self.resident = None
        self._session_factory = entry.RESIDENT.get(model_id)
        self._handler = entry.HANDLERS.get(model_id)
        if self._handler is None:
            raise SystemExit(f"No worker handler for model {model_id!r}")

    # -- lifecycle -----------------------------------------------------------
    def expired(self) -> bool:
        return self.clock() - self.started >= MAX_SECONDS

    def idle_for(self) -> float:
        return self.clock() - self.last_active

    def should_exit(self) -> bool:
        """Only ever true while nothing is running: an in-flight attempt is
        allowed to finish, and the Job deadline covers the case where it hangs."""
        if self.running is not None:
            return False
        return self.expired() or self.idle_for() >= IDLE_SECONDS

    def warm_up(self) -> None:
        """Load before the first visitor rather than inside their attempt."""
        if self._session_factory is None:
            return
        try:
            with self.model_lock:
                self.resident = self._session_factory()
                seconds = self.resident.load()
            _log(f"model resident after {seconds:.1f}s")
        except Exception as failure:
            # Not fatal here: the attempt path reports it, and reporting it as a
            # failed attempt is far more useful than a pod that will not start.
            _log(f"pre-load failed, will retry per attempt: {failure}")
            self.resident = None

    def close(self) -> None:
        if self.resident is not None:
            self.resident.close()
            self.resident = None

    # -- accepting work ------------------------------------------------------
    def accept(self, call_id: str) -> str:
        with self.lock:
            known = self.attempts.get(call_id)
            if known is not None:
                # Idempotent: a retried POST after the reply was lost must not
                # run the same attempt twice.
                return known
            if self.closing or self.expired():
                return "closing"
            if self.running is not None:
                return "busy"
            request, source = self._read_handoff(call_id)
            if request is None:
                return "unknown"
            self.attempts[call_id] = "running"
            self.running = call_id
            self.last_active = self.clock()
        threading.Thread(target=self._run, args=(call_id, request, source), daemon=True).start()
        return "accepted"

    def _read_handoff(self, call_id: str) -> tuple[dict[str, Any] | None, bytes | None]:
        path = HANDOFF_DIR / f"{call_id}.json"
        try:
            if path.stat().st_size > MAX_HANDOFF_BYTES:
                return None, None
            payload = json.loads(path.read_text())
        except (OSError, ValueError):
            return None, None
        request = payload.get("request")
        if not isinstance(request, dict) or request.get("model_id") != self.model_id:
            return None, None
        encoded = payload.get("source_png_base64")
        return request, base64.b64decode(encoded) if encoded else None

    # -- running it ----------------------------------------------------------
    def _run(self, call_id: str, request: dict[str, Any], source: bytes | None) -> None:
        attempt_id = request["attempt_id"]
        before = self._scratch_entries()
        state = "failed"
        try:
            self._dispatch(request, source)
            # A policy rejection publishes a receipt and no image and is
            # terminal rather than a fault, so the receipt is what is required.
            if not (RESULTS_ROOT / attempt_id / "receipt.json").is_file():
                raise RuntimeError("attempt finished without publishing a result")
            state = "completed"
        except BaseException as failure:
            # BaseException rather than Exception because entry._source_png
            # raises SystemExit, which in a worker thread would otherwise end
            # the thread silently and leave the attempt to time out.
            #
            # The control service cannot see inside this process, so a terminal
            # failure has to become a file or the attempt only ends at its
            # deadline, two minutes later, as a timeout the visitor cannot read.
            self._publish_failure(attempt_id, failure)
            _log(f"attempt failed: {type(failure).__name__}: {failure}")
        finally:
            self._clean_scratch(before)
            with self.lock:
                self.attempts[call_id] = state
                self.running = None
                self.last_active = self.clock()

    def _dispatch(self, request: dict[str, Any], source: bytes | None) -> None:
        # entry._source_png reads this module global at call time; a warm worker
        # has no per-attempt Secret mount to point it at. Repointed on every
        # attempt, not only the ones that carry an image, so that a request
        # without one can never be served the previous caller's upload.
        scratch = SCRATCH / f"source-{request['attempt_id']}.png"
        entry.SOURCE_FILE = str(scratch)
        if source is not None:
            scratch.write_bytes(source)
        with self.model_lock:
            if request.get("parameters", {}).get("image_mode") == "init":
                # The resident PLMS session cannot serve a DDIM initialization.
                # Release its allocation before starting a separate image child.
                self.close()
                entry._image(request, modal_shim.StubVolume())
                return
            if self.resident is None and self._session_factory is not None:
                self.resident = self._session_factory()
            if self.resident is not None:
                self.resident.run(request, modal_shim.StubVolume())
                return
            # No resident session for this model: still warm in the sense that
            # the pod, the interpreter and the imports are already here.
            self._handler(request, modal_shim.StubVolume())

    def _publish_failure(self, attempt_id: str, failure: Exception) -> None:
        try:
            destination = RESULTS_ROOT / attempt_id
            destination.mkdir(parents=True, exist_ok=True)
            (destination / "failed.json").write_text(json.dumps(
                {"error_code": "worker_failed", "detail": f"{type(failure).__name__}"}))
        except OSError as write_failure:
            _log(f"could not record the failure: {write_failure}")

    # -- scratch hygiene -----------------------------------------------------
    def _scratch_entries(self) -> set[str]:
        try:
            return set(os.listdir(SCRATCH))
        except OSError:
            return set()

    def _clean_scratch(self, before: set[str]) -> None:
        """Remove whatever this attempt left behind.

        A per-attempt Job got a fresh emptyDir; a warm one does not, and several
        wrappers write fixed filenames such as /tmp/deepdream-private-source.png.
        A model that caches something here pays to rebuild it, which is the
        right trade against one visitor's upload outliving their attempt.
        """
        for name in self._scratch_entries() - before - KEEP:
            target = SCRATCH / name
            try:
                if target.is_dir() and not target.is_symlink():
                    shutil.rmtree(target, ignore_errors=True)
                else:
                    target.unlink(missing_ok=True)
            except OSError:
                pass

    # -- cancel --------------------------------------------------------------
    def cancel(self, call_id: str) -> bool:
        with self.lock:
            if self.running != call_id:
                self.attempts.setdefault(call_id, "cancelled")
                return False
        # Killing the child ends the attempt; the thread running it then reports
        # a failure, which is the truthful outcome of a cancelled attempt.
        if self.resident is not None:
            self.resident.close()
            return True
        return False


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    worker: Worker = None  # type: ignore[assignment]

    def log_message(self, *args: Any) -> None:  # noqa: D401 - silence access logs
        """Access logs would carry call ids and nothing useful."""

    def _reply(self, status: int, body: dict[str, Any]) -> None:
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        if self.path != "/healthz":
            return self._reply(404, {"error": "not found"})
        worker = self.worker
        self._reply(200, {"ok": True, "model": worker.model_id,
                          "busy": worker.running is not None, "closing": worker.closing,
                          "attempts": len(worker.attempts)})

    def do_POST(self) -> None:
        if self.path not in ("/attempt", "/cancel"):
            return self._reply(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._reply(400, {"error": "invalid request"})
        if not 0 < length <= 4096:
            return self._reply(400, {"error": "invalid request"})
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self._reply(400, {"error": "invalid request"})
        if not isinstance(body, dict) or not _authorized(body.get("token")):
            return self._reply(401, {"error": "unauthorized"})
        call_id = body.get("call_id")
        if not isinstance(call_id, str) or CALL_ID.fullmatch(call_id) is None:
            return self._reply(400, {"error": "invalid call"})
        if self.path == "/cancel":
            return self._reply(200, {"cancelled": self.worker.cancel(call_id)})
        self._reply(200, {"state": self.worker.accept(call_id)})


def _authorized(supplied: Any) -> bool:
    import hmac
    return isinstance(supplied, str) and bool(TOKEN) and hmac.compare_digest(supplied, TOKEN)


def main() -> int:
    if not MODEL_ID:
        raise SystemExit("OLD_MODELS_MODEL_ID is required")
    if len(TOKEN) < 32:
        raise SystemExit("OLD_MODELS_WORKER_TOKEN of at least 32 characters is required")
    worker = Worker(MODEL_ID)
    Handler.worker = worker
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.5}, daemon=True).start()
    _log(f"listening on {PORT}, idle {IDLE_SECONDS:.0f}s, absolute {MAX_SECONDS:.0f}s")
    worker.warm_up()
    try:
        while not worker.should_exit():
            time.sleep(1.0)
    finally:
        worker.closing = True
        server.shutdown()
        worker.close()
    reason = "absolute lifetime reached" if worker.expired() else "idle"
    _log(f"exiting: {reason}, {len(worker.attempts)} attempts served")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
