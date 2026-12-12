"""Fail-closed external output-review hook for G42 Mini serving.

Codex supplies the real shared checker. This module:
- requires an injected review_hook for any success publish
- may only authorize unchanged PNG bytes (hash must match actual file)
- returns policy_version + artifact hash on allow
- absence / rejection / timeout / hash mismatch → no success publish
- never stamps pending-then-publish-as-ready
"""
from __future__ import annotations

import hashlib
import time
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Union

from errors import OutputReviewError

ReviewHook = Callable[[Path, Mapping[str, Any]], Mapping[str, Any]]


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            b = f.read(1024 * 1024)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def review_one_image(
    image_path: Path,
    binding: Mapping[str, Any],
    *,
    review_hook: Optional[ReviewHook],
    timeout_seconds: float = 30.0,
) -> Dict[str, Any]:
    """Invoke external review for one PNG. Fail closed on any problem."""
    if review_hook is None:
        raise OutputReviewError(
            "external review_hook is required before publish; "
            "absence is not a pending-then-ready stamp"
        )
    image_path = Path(image_path)
    if not image_path.is_file():
        raise OutputReviewError(f"review image missing: {image_path}")
    actual_hash = _sha256_file(image_path)
    actual_bytes = image_path.stat().st_size
    payload = {
        **dict(binding),
        "artifact_path": str(image_path),
        "artifact_sha256": actual_hash,
        "artifact_bytes": actual_bytes,
    }
    started = time.monotonic()
    try:
        result = review_hook(image_path, payload)
    except Exception as e:
        raise OutputReviewError(f"external review raised: {e}") from e
    elapsed = time.monotonic() - started
    if elapsed > timeout_seconds:
        raise OutputReviewError(
            f"external review exceeded timeout {timeout_seconds}s (took {elapsed:.3f}s)"
        )
    if not isinstance(result, Mapping):
        raise OutputReviewError("review_hook must return a mapping")
    if result.get("policy_allowed") is not True:
        raise OutputReviewError(
            f"external review rejected publication: {result.get('note') or result}"
        )
    policy_version = result.get("policy_version")
    if not isinstance(policy_version, str) or not policy_version.strip():
        raise OutputReviewError("external review missing non-empty policy_version")
    returned_hash = result.get("artifact_sha256") or result.get("output_sha256")
    if not isinstance(returned_hash, str) or not returned_hash:
        raise OutputReviewError("external review must return artifact_sha256 of reviewed bytes")
    if returned_hash != actual_hash:
        raise OutputReviewError(
            f"review hash mismatch: hook={returned_hash} actual={actual_hash}; "
            "hook may only authorize unchanged bytes"
        )
    # Re-hash after review to catch mutation during hook.
    after = _sha256_file(image_path)
    if after != actual_hash:
        raise OutputReviewError("PNG bytes changed during review; refuse publish")
    return {
        "policy_allowed": True,
        "policy_version": policy_version.strip(),
        "artifact_sha256": actual_hash,
        "artifact_bytes": actual_bytes,
        "review_seconds": elapsed,
        "output_review": {
            "status": "allowed",
            "hook": "injected_external_review",
            "policy_version": policy_version.strip(),
            "artifact_sha256": actual_hash,
        },
    }


def review_images(
    image_paths: Sequence[Path],
    binding: Mapping[str, Any],
    *,
    review_hook: Optional[ReviewHook],
    timeout_seconds: float = 30.0,
) -> Dict[str, Any]:
    """Review every image; any failure refuses the whole publish set."""
    if not image_paths:
        raise OutputReviewError("no images to review")
    reviews = []
    for path in image_paths:
        per = dict(binding)
        per["filename"] = Path(path).name
        reviews.append(
            review_one_image(
                path, per, review_hook=review_hook, timeout_seconds=timeout_seconds
            )
        )
    versions = {r["policy_version"] for r in reviews}
    if len(versions) != 1:
        raise OutputReviewError(f"inconsistent policy_version across images: {versions}")
    return {
        "policy_allowed": True,
        "policy_version": next(iter(versions)),
        "images": reviews,
        "output_review": {
            "status": "allowed",
            "hook": "injected_external_review",
            "policy_version": next(iter(versions)),
            "image_count": len(reviews),
            "artifact_sha256_list": [r["artifact_sha256"] for r in reviews],
        },
    }


def make_allow_unchanged_hook(policy_version: str) -> ReviewHook:
    """Test/operator helper: authorize only if file still matches precomputed hash."""

    def _hook(image_path: Path, binding: Mapping[str, Any]) -> Dict[str, Any]:
        digest = _sha256_file(Path(image_path))
        expected = binding.get("artifact_sha256")
        if expected and expected != digest:
            return {
                "policy_allowed": False,
                "policy_version": policy_version,
                "artifact_sha256": digest,
                "note": "bytes changed vs binding",
            }
        return {
            "policy_allowed": True,
            "policy_version": policy_version,
            "artifact_sha256": digest,
            "note": "test/operator allow-unchanged hook — not a fabricated Codex policy",
        }

    return _hook


def make_deny_hook(policy_version: str = "deny-fixture") -> ReviewHook:
    def _hook(image_path: Path, binding: Mapping[str, Any]) -> Dict[str, Any]:
        return {
            "policy_allowed": False,
            "policy_version": policy_version,
            "artifact_sha256": _sha256_file(Path(image_path)),
            "note": "FIXTURE deny — not a production policy decision",
        }

    return _hook


def make_hash_mismatch_hook(policy_version: str = "mismatch-fixture") -> ReviewHook:
    def _hook(image_path: Path, binding: Mapping[str, Any]) -> Dict[str, Any]:
        return {
            "policy_allowed": True,
            "policy_version": policy_version,
            "artifact_sha256": "0" * 64,
            "note": "FIXTURE wrong hash",
        }

    return _hook


def make_slow_hook(delay_seconds: float, policy_version: str = "slow-fixture") -> ReviewHook:
    def _hook(image_path: Path, binding: Mapping[str, Any]) -> Dict[str, Any]:
        time.sleep(delay_seconds)
        return {
            "policy_allowed": True,
            "policy_version": policy_version,
            "artifact_sha256": _sha256_file(Path(image_path)),
        }

    return _hook
