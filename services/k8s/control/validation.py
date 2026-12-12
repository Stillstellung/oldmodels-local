"""Request validation for the spawn operation.

Faithful transcription of the guards in
services/workers/sd14/modal_service.py: valid_id (:43), fixed_parameters
(:47-50), check_prompt (:88-94) and the shared spawn preconditions (:421-425).
The comparator's type strictness matters and is easy to lose: a numeric
expectation accepts int or float but NOT bool, because `type(True)` is `bool`.
"""
from __future__ import annotations

import base64
import hashlib
import re
from typing import Any

from registry import MAX_DEADLINE_SECONDS, ModelSpec, expected_parameters

ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,95}")
UPLOAD_ID = re.compile(r"upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
SHA256 = re.compile(r"[a-f0-9]{64}")
BLOCKED = re.compile(
    r"\b(nude|naked|porn|pornographic|sex|sexual|nsfw|gore|beheading|dismembered)\b", re.I)
MAX_PROMPT_CHARS = 500


class Rejected(Exception):
    """A request that must never reach a worker. Carries no caller data."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def valid_id(value: Any) -> bool:
    return isinstance(value, str) and ID.fullmatch(value) is not None


def fixed_parameters(actual: Any, expected: dict[str, Any]) -> bool:
    if not isinstance(actual, dict) or set(actual) != set(expected):
        return False
    for key, value in expected.items():
        if actual[key] != value:
            return False
        if type(value) in (int, float):
            # int or float accepted; bool is neither, so True != 1 here.
            if type(actual[key]) not in (int, float):
                return False
        elif type(actual[key]) is not type(value):
            return False
    return True


def check_prompt(prompt: Any) -> bool:
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
        return False
    return BLOCKED.search(prompt) is None


def _source_bytes(body: dict[str, Any], source: dict[str, Any], limit: int) -> bytes:
    encoded, digest = body.get("source_image_base64"), source.get("source_image_sha256")
    if not isinstance(digest, str) or SHA256.fullmatch(digest) is None:
        raise Rejected("Invalid private source")
    if not isinstance(encoded, str) or len(encoded) > 4 * ((limit + 2) // 3):
        raise Rejected("Invalid private source")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except Exception:
        raise Rejected("Invalid source encoding")
    if not 0 < len(raw) <= limit or hashlib.sha256(raw).hexdigest() != digest:
        raise Rejected("Invalid source integrity")
    return raw


def validate_spawn(body: dict[str, Any], spec: ModelSpec, profile: str, now: float) -> dict[str, Any]:
    """Return the accepted, normalized worker input, or raise Rejected.

    Nothing is trusted from the caller: identity, seed, deadline, the exact
    accession/runtime/preset triple, the exact parameter set and the input shape
    are all checked before anything is scheduled.
    """
    seed, deadline = body.get("seed"), body.get("deadline_at")
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise Rejected("Invalid request")
    if type(deadline) not in (int, float) or not now < deadline <= now + MAX_DEADLINE_SECONDS:
        raise Rejected("Invalid request")
    if deadline > now + spec.deadline_seconds:
        raise Rejected("Invalid request")
    run_id, attempt_id = body.get("run_id"), body.get("attempt_id")
    if not valid_id(run_id) or not valid_id(attempt_id):
        raise Rejected("Invalid identity")

    preset_id = body.get("preset_id")
    if (body.get("model_id", spec.model_id) != spec.model_id or
            body.get("accession_id") != spec.accession_id or
            body.get("runtime_id") != spec.runtime_for(profile) or
            not isinstance(preset_id, str) or preset_id not in spec.presets):
        raise Rejected("Invalid accession")
    preset = spec.presets[preset_id]
    input_kind = preset["input_kind"]
    try:
        expected = expected_parameters(spec, preset_id, body.get("parameters"))
    except (TypeError, ValueError, OverflowError):
        raise Rejected("Invalid parameters")
    if expected is None or not fixed_parameters(body.get("parameters"), expected):
        raise Rejected("Invalid parameters")

    source = body.get("input")
    # The validated parameter set travels with the request: models such as BigGAN
    # take caller-chosen values from it, and the worker must use the checked copy
    # rather than re-reading anything unvalidated.
    accepted: dict[str, Any] = {"seed": seed, "deadline_at": float(deadline),
                                "run_id": run_id, "attempt_id": attempt_id,
                                "preset_id": body["preset_id"],
                                "model_id": spec.model_id,
                                "parameters": expected}

    if spec.runtime_for(profile).endswith("-local-gpu-v1"):
        accepted["experimental_runtime"] = spec.runtime_for(profile)

    if spec.template == "museum":
        from services.workers.museum.controls import validate
        try:
            validate({"model": spec.model_id, "seed": seed, "prompt": body.get("prompt")})
        except ValueError:
            raise Rejected("Invalid caption")
        accepted.update(accession_id=spec.accession_id, runtime_id=body["runtime_id"], input=source)

    if input_kind == "image_text":
        prompt = body.get("prompt")
        if (not check_prompt(prompt) or not isinstance(source, dict) or
                set(source) != {"kind", "prompt", "source_image_id", "source_image_sha256"} or
                source["kind"] != input_kind or source["prompt"] != prompt or
                not isinstance(source["source_image_id"], str) or not UPLOAD_ID.fullmatch(source["source_image_id"])):
            raise Rejected("Invalid image input")
        limit = 4 * 1024**2 if spec.model_id == "sdxl" else 1024**2
        accepted.update(prompt=prompt, source_png=_source_bytes(body, source, limit),
                        source_image_id=source["source_image_id"], source_image_sha256=source["source_image_sha256"])
    elif input_kind == "latent":
        if source != {"kind": "latent"}:
            raise Rejected("Invalid latent request")
    elif input_kind == "text":
        prompt = body.get("prompt")
        if source != {"kind": "text", "prompt": prompt} or not check_prompt(prompt):
            raise Rejected("Invalid request")
        accepted["prompt"] = prompt
    elif input_kind == "image":
        # Two shapes. A private upload arrives as bytes and must be addressed by
        # an upload id. An exhibit image the container already holds is addressed
        # by a declared id and carries no bytes, so its digest is optional: the
        # Node admission module has already checked it against its own table
        # (deepdream-admission.mjs:64-69).
        if (not isinstance(source, dict) or source.get("kind") != "image"
                or not isinstance(source.get("source_image_id"), str)):
            raise Rejected("Invalid source")
        source_id = source["source_image_id"]
        fixed = source_id in spec.fixed_source_ids
        if fixed and (body.get("source_image_base64") is not None or
                      (spec.model_id == "pix2pix" and preset_id != "facades-label2photo-256-eval-v1")):
            raise Rejected("Invalid fixed source")
        if not fixed and UPLOAD_ID.fullmatch(source_id) is None:
            raise Rejected("Invalid source")
        with_digest = {"kind", "source_image_id", "source_image_sha256"}
        allowed = [with_digest] if not fixed else [with_digest, {"kind", "source_image_id"}]
        if set(source) not in allowed:
            raise Rejected("Invalid source")
        accepted["source_image_id"] = source_id
        if "source_image_sha256" in source:
            accepted["source_image_sha256"] = source["source_image_sha256"]
        if not fixed:
            accepted["source_png"] = _source_bytes(body, source, 1024**2)
    else:  # pragma: no cover - registry is closed
        raise Rejected("Unsupported model")
    return accepted
