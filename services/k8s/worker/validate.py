"""Prompt validation for a model whose tokenizer cannot live in the control plane.

A prompt is tokenized and policy-checked inside the visitor's POST /api/runs,
so it cannot afford to start a pod: the Node client allows 50 s and the hosted
control function allowed 45. For Stable Diffusion and ControlNet that is one
CLIP tokenizer the control service loads in-process and the question is closed.

It is not closed for the 2021 text models, and the reason is worth stating
because the obvious fix is the wrong one. VQGAN+CLIP's tokenizer is not a
vocabulary file: prompt.py re-hashes CLIP's clip.py, runs `git rev-parse` and
`git diff --exit-code` against a real working tree, and imports clip.clip, which
pulls torch, torchvision, PIL, tqdm, ftfy and regex. Putting that in the control
service would drag the git binary, a checked-out source tree and two gigabytes
of torch into an image that today is python:3.10-slim plus fastapi. DALL-E
Mini's needs JAX and a 34 MB hash per call; Disco's is the light one.

So validation goes where the hosted service put it: on the model's own image.
modal_service.py fans each one out to its own function (validate_vqgan,
validate_mini, validate_disco), each cpu=1 memory=4096 timeout=45 and no GPU.
The Kubernetes equivalent is a small always-on CPU Deployment per text model,
which also keeps them off the card entirely, so they never contend with the
single warm GPU worker.

What this returns is the tokenization only. The prompt policy stays in the
control service, which already owns it for every other model: one copy of the
rule, applied in one place.
"""
from __future__ import annotations

import hmac
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

# A validator never touches the card. The models that need one are exactly the
# models whose tokenizer cannot leave their own image, and the GPU belongs to
# the single warm worker; JAX in particular finds its CUDA plugin installed,
# tries that backend first and fails hard when there is no device. Set before
# any model module is imported, which is why it is here and not in a handler.
os.environ.setdefault("JAX_PLATFORMS", "cpu")

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

MODEL_ID = os.environ.get("OLD_MODELS_MODEL_ID", "")
PORT = int(os.environ.get("OLD_MODELS_VALIDATE_PORT", "8081"))
TOKEN = os.environ.get("OLD_MODELS_WORKER_TOKEN", "")
#: Matches the control service's own cap (app.py MAX_PROMPT_CHARS), so an
#: oversized prompt is refused before any tokenizer sees it.
MAX_PROMPT_CHARS = 500


def _vqgan(prompt: str) -> dict[str, Any]:
    """Exact early-CLIP BPE, with the source tree's identity proven per call.

    The revision is not a constant here: it is the `git rev-parse` output of the
    staged tree, and the admission module compares it against its own pin. That
    is what makes a swapped tokenizer visible rather than silent.
    """
    from services.workers.vqgan_clip.prompt import tokenize_prompt
    return tokenize_prompt(prompt)


def _dalle_mini(prompt: str) -> dict[str, Any]:
    """The author's own normalization and BPE, counted before any truncation.

    `random.seed(0)` inside `normalize_and_count` is load-bearing rather than
    tidiness: the author's `<person>` expansion draws from the global RNG, so
    without it the token count admission computes would not be the one
    generation goes on to produce.
    """
    from tokenizer import validate_prompt
    counted = validate_prompt(prompt)
    # The normalized prompt itself is the caller's text after expansion and has
    # no business crossing back; its digest is what the receipt is bound to.
    return {key: value for key, value in counted.items() if key != "normalized_prompt"}


def _sdxl(prompt):
    from services.workers.sdxl.runtime import tokenize
    return tokenize(prompt)


def _disco(prompt):
    from services.workers.disco.request import validate_prompt
    value = validate_prompt(prompt)
    return {**value, "token_count_including_special": value["token_count"]}


VALIDATORS: dict[str, Callable[[str], dict[str, Any]]] = {
    "vqgan-clip": _vqgan,
    "dalle-mini": _dalle_mini,
    "dalle-mega": _dalle_mini,
    "sdxl": _sdxl,
    "disco-diffusion": _disco,
}


def _log(message: str) -> None:
    print(f"validate[{MODEL_ID}] {message}", file=sys.stderr, flush=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    validator: Callable[[str], dict[str, Any]] = None  # type: ignore[assignment]

    def log_message(self, *args: Any) -> None:
        """Access logs would carry prompts."""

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
        self._reply(200, {"ok": True, "model": MODEL_ID})

    def do_POST(self) -> None:
        if self.path != "/validate":
            return self._reply(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._reply(400, {"error": "invalid request"})
        # Generous enough for a 500-character prompt once JSON-escaped.
        if not 0 < length <= 8192:
            return self._reply(400, {"error": "invalid request"})
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self._reply(400, {"error": "invalid request"})
        if not isinstance(body, dict) or not _authorized(body.get("token")):
            return self._reply(401, {"error": "unauthorized"})
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
            return self._reply(400, {"error": "invalid prompt"})
        try:
            self._reply(200, self.validator(prompt))
        except Exception as failure:
            # A refusal and an outage are indistinguishable to the caller, which
            # turns both into policy_unavailable. Saying which in the log is the
            # only way to tell a bad prompt from a broken staging directory.
            _log(f"validation failed: {type(failure).__name__}: {failure}")
            self._reply(500, {"error": "validation failed"})


def _authorized(supplied: Any) -> bool:
    return isinstance(supplied, str) and bool(TOKEN) and hmac.compare_digest(supplied, TOKEN)


def main() -> int:
    if sys.argv[1:] == ["--once"]:
        request = json.loads(Path("/request/request.json").read_text())
        result = VALIDATORS[request["model_id"]](request["prompt"])
        Path("/results/tokens.json").write_text(json.dumps(result))
        return 0
    validator = VALIDATORS.get(MODEL_ID)
    if validator is None:
        raise SystemExit(f"No prompt validator for model {MODEL_ID!r}")
    if len(TOKEN) < 32:
        raise SystemExit("OLD_MODELS_WORKER_TOKEN of at least 32 characters is required")
    # Warmed before the port opens, because the first call pays for loading the
    # BPE ranks and this one is inside a visitor's request.
    started = time.monotonic()
    validator("a blue ceramic teapot")
    _log(f"tokenizer ready after {time.monotonic() - started:.2f}s")
    Handler.validator = staticmethod(validator)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    _log(f"listening on {PORT}")
    server.serve_forever(poll_interval=0.5)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
