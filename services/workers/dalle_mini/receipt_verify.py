"""Expected-job admission verifier for Mini receipts (C028).

Rejects mismatches against explicit job (run_id/attempt_id/prompt/seed) and
pinned inventory hashes. Does not accept arbitrary code/hash fields as truth.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence

from constants import (
    EXPECTED_HEIGHT,
    EXPECTED_WIDTH,
    FRAMEWORK_PINS,
    MINI_REPO_ID,
    MINI_REVISION,
    MINI_WEIGHT_PUBLISHED_SHA256,
    MINI_WEIGHT_PUBLISHED_SIZE,
    PACKET,
    PRODUCTION_MODEL_IDS,
    VQGAN_JAX_COMMIT,
    VQGAN_REPO_ID,
    VQGAN_REVISION,
    VQGAN_WEIGHT_PUBLISHED_SHA256,
    VQGAN_WEIGHT_PUBLISHED_SIZE,
)
from errors import JobBindingError
from png_validate import validate_png_rgb_256


def verify_receipt_against_job(
    receipt: Mapping[str, Any],
    *,
    expected_run_id: str,
    expected_attempt_id: str,
    expected_prompt: str,
    expected_seed: int,
    expected_image_count: int,
    image_paths: Sequence[Path],
    expected_model_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Return ok dict or raise JobBindingError / ArtifactError."""
    errors: List[str] = []

    def need(cond: bool, msg: str) -> None:
        if not cond:
            errors.append(msg)

    need(receipt.get("packet") == PACKET, f"packet want {PACKET} got {receipt.get('packet')!r}")
    need(receipt.get("run_id") == expected_run_id, "run_id mismatch")
    need(receipt.get("attempt_id") == expected_attempt_id, "attempt_id mismatch")
    need(receipt.get("prompt") == expected_prompt, "prompt mismatch (must be unmodified)")
    need(receipt.get("seed") == expected_seed or receipt.get("prng_policy", {}).get("request_seed") == expected_seed,
         "seed mismatch")
    need(receipt.get("image_count") == expected_image_count, "image_count mismatch")

    mid = receipt.get("model_id")
    if expected_model_id is not None:
        need(mid == expected_model_id, f"model_id mismatch want {expected_model_id!r}")
    need(mid in PRODUCTION_MODEL_IDS, f"non-production model_id {mid!r}")

    model = receipt.get("model") or {}
    need(model.get("repo_id") == MINI_REPO_ID, "mini repo_id pin mismatch")
    need(model.get("revision") == MINI_REVISION, "mini revision pin mismatch")
    need(model.get("published_sha256") == MINI_WEIGHT_PUBLISHED_SHA256, "mini published hash mismatch")

    decoder = receipt.get("decoder") or {}
    need(decoder.get("repo_id") == VQGAN_REPO_ID, "vqgan repo_id pin mismatch")
    need(decoder.get("revision") == VQGAN_REVISION, "vqgan revision pin mismatch")
    need(decoder.get("published_sha256") == VQGAN_WEIGHT_PUBLISHED_SHA256, "vqgan published hash mismatch")
    need(decoder.get("vqgan_jax_commit") == VQGAN_JAX_COMMIT, "vqgan-jax commit pin missing/mismatch")

    images = receipt.get("images") or []
    need(len(images) == expected_image_count, f"receipt images len {len(images)} != {expected_image_count}")
    need(len(image_paths) == expected_image_count, f"path count {len(image_paths)} != {expected_image_count}")

    for idx, (img, path) in enumerate(zip(images, image_paths)):
        w, h, nbytes = validate_png_rgb_256(path)
        raw = path.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        need(img.get("sha256") == digest, f"image[{idx}] sha256 mismatch vs file")
        need(img.get("bytes") == nbytes, f"image[{idx}] bytes mismatch")
        need(img.get("width") == w == EXPECTED_WIDTH, f"image[{idx}] width")
        need(img.get("height") == h == EXPECTED_HEIGHT, f"image[{idx}] height")
        need(img.get("seed") == (expected_seed + idx) % (2**32), f"image[{idx}] seed derivation")

    # Reject arbitrary free-form "ok" / forged pin fields replacing inventory.
    cv = receipt.get("checkpoint_verify") or {}
    need(cv.get("verified") is True, "checkpoint_verify.verified must be True")
    arts = cv.get("artifacts") or {}
    for name, pub_sha, pub_size in (
        ("mini", MINI_WEIGHT_PUBLISHED_SHA256, MINI_WEIGHT_PUBLISHED_SIZE),
        ("vqgan", VQGAN_WEIGHT_PUBLISHED_SHA256, VQGAN_WEIGHT_PUBLISHED_SIZE),
    ):
        a = arts.get(name) or {}
        need(a.get("match") is True, f"checkpoint_verify {name}.match")
        need(a.get("published_sha256") == pub_sha, f"checkpoint_verify {name} published hash")
        need(a.get("local_sha256") == pub_sha, f"checkpoint_verify {name} local hash")
        need(a.get("local_bytes") == pub_size, f"checkpoint_verify {name} size")

    # Unknown top-level success forgeries
    for banned in ("arbitrary_code", "override_hash", "admin_force_ok"):
        need(banned not in receipt, f"forbidden field {banned}")

    if errors:
        raise JobBindingError("admission failed: " + "; ".join(errors))

    return {
        "ok": True,
        "packet": PACKET,
        "run_id": expected_run_id,
        "attempt_id": expected_attempt_id,
        "image_count": expected_image_count,
        "framework_pins": dict(FRAMEWORK_PINS),
    }
