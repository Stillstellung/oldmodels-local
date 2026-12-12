"""The provider control plane, reimplemented for Kubernetes.

One POST endpoint carrying every operation, authenticated by a shared secret in
the JSON body. That shape is not a design choice: it is the contract
services/providers/modal-http.mjs already speaks, and the point of this service
is that the Node app does not have to change to use it.

Response discipline, all of which the Node client depends on:
  * always answer 200 with JSON for a handled case; it collapses every non-2xx
    into one opaque error and, for spawn, into an unrecoverable uncertainty.
  * keep the body under 6 MiB and png_base64 under 5592408 standard-alphabet chars.
  * spawn answers within 20 s by accepting, never by waiting for a pod.
  * read is a zero-wait poll and prefers 'unresolved' to any invented failure.
"""
from __future__ import annotations

import hmac
import json
import os
import time
import urllib.request
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

import registry
from backend import CALL_ID, PublishedResults
from validation import Rejected, check_prompt, validate_spawn

CLIP_REVISION = "32bd64288804d66eefd0ccbe215aa642df71cc41"
SD14_POLICY_VERSION = "sd14-beta-v1"
MAX_PROMPT_CHARS = 500

#: Models this process can tokenize itself. One CLIP tokenizer, loaded once.
IN_PROCESS_TOKENIZER = ("sd-1-4", "controlnet", "laion400m")

#: The policy string each model's admission module compares exactly. The policy
#: itself is one rule applied here, not once per model image: a validator
#: returns the tokenization and nothing else.
POLICY_VERSIONS = {
    "sd-1-4": SD14_POLICY_VERSION,
    "controlnet": SD14_POLICY_VERSION,
    "vqgan-clip": "vqgan-beta-v1",
    "dalle-mini": "mini-beta-v1",
    "dalle-mega": "mini-beta-v1",
    "laion400m": "laion-beta-v1",
    "sdxl": "sdxl-input-v1",
    "disco-diffusion": "disco-beta-v1",
}

#: A prompt check runs inside the visitor's POST. The Node client allows 50 s
#: and the hosted control function allowed 45, so this leaves room to answer.
VALIDATE_TIMEOUT_SECONDS = 20

app = FastAPI(title="oldmodels-control", docs_url=None, redoc_url=None, openapi_url=None)

_state: dict[str, Any] = {"backend": None, "token": None, "profile": registry.DEFAULT_PROFILE,
                          "tokenizer": None, "validators": {}, "worker_token": "",
                          "tokenizer_dir": os.environ.get("OLD_MODELS_TOKENIZER_DIR", "/opt/tokenizer")}


def configure(backend: PublishedResults, token: str, profile: str,
              tokenizer_dir: str = "/opt/tokenizer",
              validators: dict[str, str] | None = None,
              worker_token: str = "", post=None) -> None:
    if not isinstance(token, str) or len(token) < 32:
        raise ValueError("A service token of at least 32 characters is required")
    _state.update(backend=backend, token=token, profile=profile,
                  tokenizer_dir=tokenizer_dir, tokenizer=None,
                  validators=dict(validators or {}), worker_token=worker_token,
                  post=post or _post_json)


def _tokenizer():
    """Loaded once, in this process. A prompt check runs inside the visitor's
    POST /api/runs, so it cannot afford to start a pod: the Node client allows
    50 s and the original control container allowed 45 s."""
    if _state["tokenizer"] is None:
        from transformers import CLIPTokenizer
        _state["tokenizer"] = CLIPTokenizer.from_pretrained(
            _state["tokenizer_dir"], local_files_only=True)
    return _state["tokenizer"]


def _post_json(url: str, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
    request = urllib.request.Request(url, data=json.dumps(payload).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read(65536))


def _remote_tokenize(model_id: str, prompt: str) -> dict[str, Any]:
    """Tokenize on the model's own image. See services/k8s/worker/validate.py for
    why this is not folded into this process."""
    url = _state["validators"][model_id]
    try:
        answer = _state["post"](url, {"token": _state["worker_token"], "prompt": prompt},
                                VALIDATE_TIMEOUT_SECONDS)
    except Exception as failure:
        # The admission module turns any failure into policy_unavailable, which
        # the visitor reads as an outage. It is one, so say so here.
        raise HTTPException(status_code=503, detail="Tokenizer unavailable") from failure
    if (not isinstance(answer, dict) or not isinstance(answer.get("tokenizer_revision"), str)
            or not isinstance(answer.get("token_count_including_special"), int)
            or isinstance(answer.get("token_count_including_special"), bool)):
        raise HTTPException(status_code=503, detail="Tokenizer unavailable")
    # The whole attestation, not two fields of it. An admission module compares
    # more than a count: Mini's also pins the normalization asset's digest and
    # the seed its expansion ran under, and dropping those reaches the visitor
    # as "generation checks are temporarily unavailable".
    #
    # The policy verdict is deliberately not among them; it is added by the
    # caller after this returns, so a validator cannot decide what is allowed.
    return {key: value for key, value in answer.items()
            if key not in ("policy_allowed", "policy_version")}


def _authorize(body: dict[str, Any]) -> None:
    supplied = body.pop("service_token", "")
    expected = _state["token"]
    if not isinstance(supplied, str) or not expected or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")


def _validate(body: dict[str, Any]) -> dict[str, Any]:
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
        raise HTTPException(status_code=400, detail="Invalid prompt")
    model_id = body.get("model_id", "sd-1-4")
    if not isinstance(model_id, str) or model_id not in registry.served_models():
        raise HTTPException(status_code=400, detail="Unsupported tokenizer")
    policy_version = POLICY_VERSIONS.get(model_id)
    if policy_version is None:
        # Every other model is latent- or image-driven and never tokenizes.
        raise HTTPException(status_code=400, detail="Unsupported tokenizer")
    if model_id in _state["validators"]:
        tokenized = _remote_tokenize(model_id, prompt)
    elif model_id == "laion400m":
        from transformers import BertTokenizerFast
        root = os.environ.get("OLD_MODELS_BERT_DIR", "/opt/models/laion400m/bert")
        tokenizer = BertTokenizerFast.from_pretrained(root, local_files_only=True)
        tokenized = {"token_count_including_special": len(tokenizer(prompt, truncation=False)["input_ids"]),
                     "tokenizer_revision": "86b5e0934494bd15c9632b12f734a8a67f723594"}
    elif model_id in IN_PROCESS_TOKENIZER:
        token_ids = _tokenizer()(prompt, truncation=False, add_special_tokens=True)["input_ids"]
        tokenized = {"token_count_including_special": len(token_ids),
                     "tokenizer_revision": CLIP_REVISION}
    elif hasattr(_state["backend"], "tokenize"):
        try:
            tokenized = _state["backend"].tokenize(model_id, registry.spec_for(model_id).template, prompt)
        except Exception as failure:
            raise HTTPException(status_code=503, detail="Tokenizer unavailable") from failure
    else:
        raise HTTPException(status_code=400, detail="Unsupported tokenizer")
    # One policy, applied here for every model rather than once per image.
    return {**tokenized, "policy_allowed": check_prompt(prompt), "policy_version": policy_version}


def _spawn(body: dict[str, Any]) -> dict[str, Any]:
    model_id = body.get("model_id", "sd-1-4")
    if model_id not in registry.served_models():
        # Not merely unknown: a model this deployment has not enabled has no
        # worker image, so accepting it would strand the attempt.
        raise HTTPException(status_code=400, detail="Unsupported model")
    try:
        spec = registry.spec_for(model_id)
    except KeyError:
        raise HTTPException(status_code=400, detail="Unsupported model")
    try:
        accepted = validate_spawn(body, spec, _state["profile"], time.time())
    except Rejected as rejected:
        raise HTTPException(status_code=400, detail=rejected.detail)
    call_id = _state["backend"].spawn(model_id, spec.template, accepted)
    return {"callId": call_id}


@app.post("/")
def control(body: dict) -> JSONResponse:
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid request")
    _authorize(body)
    operation = body.get("operation")

    if operation == "validate":
        return JSONResponse(_validate(body))
    if operation == "spawn":
        return JSONResponse(_spawn(body))

    call_id = body.get("call_id")
    if not isinstance(call_id, str) or not CALL_ID.fullmatch(call_id):
        raise HTTPException(status_code=400, detail="Invalid call")
    if operation == "cancel":
        return JSONResponse(_state["backend"].cancel(call_id))
    if operation == "read":
        return JSONResponse(_state["backend"].read(call_id))
    raise HTTPException(status_code=400, detail="Invalid operation")


@app.get("/healthz")
async def healthz() -> dict[str, Any]:
    """Liveness only. Deliberately reveals nothing about models or queue state."""
    return {"ok": True, "models": len(registry.served_models())}
