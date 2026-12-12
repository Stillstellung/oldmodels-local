"""Credential-free allowlisted environment for supervised native Mini workers.

NEVER pass ``env={**os.environ, ...}``. Model after
``services/workers/stylegan/modal_runtime.py`` and
``services/workers/laion400m/runtime.py``.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Dict, Mapping, Optional

from constants import (
    CHILD_ENV_ALLOWLIST,
    CHILD_ENV_FORCED,
    DEFAULT_SERVING_JAX_PLATFORM,
    SERVING_JAX_PLATFORMS,
)
from errors import GpuConfigError


def build_child_env(
    work: Path,
    *,
    jax_platforms: Optional[str] = None,
    extra: Optional[Mapping[str, str]] = None,
    require_gpu: bool = True,
) -> Dict[str, str]:
    """Build a minimal credential-free environment for the native child.

    ``require_gpu=True`` (serving path): JAX_PLATFORMS must be an explicit GPU
    platform (cuda/gpu). CPU is refused — fail clearly rather than silent fallback.

    ``require_gpu=False``: allowed only for labeled CPU import/preflight helpers,
    never for ``run_to_volume`` / production generate.
    """
    environment: Dict[str, str] = {}
    for key in CHILD_ENV_ALLOWLIST:
        if key in os.environ and os.environ[key] != "":
            environment[key] = os.environ[key]

    environment.update(CHILD_ENV_FORCED)
    environment["HOME"] = str(work)
    environment["TMPDIR"] = str(work)

    platform = (jax_platforms or os.environ.get("JAX_PLATFORMS") or "").strip()
    if require_gpu:
        if not platform:
            platform = DEFAULT_SERVING_JAX_PLATFORM
        # CUDA must be first. Register CPU only for the original Flax loader;
        # _try_jax_backend separately requires default CUDA and transfers params.
        parts = [p.strip().lower() for p in platform.split(",") if p.strip()]
        if parts not in (["cuda"], ["gpu"], ["cuda", "cpu"], ["gpu", "cpu"]):
            raise GpuConfigError(
                f"serving path requires explicit GPU JAX_PLATFORMS in "
                f"{sorted(SERVING_JAX_PLATFORMS)} as the required default backend; got {platform!r}"
            )
        environment["JAX_PLATFORMS"] = platform
    else:
        # Preflight / import-only: caller may set cpu explicitly.
        if platform:
            environment["JAX_PLATFORMS"] = platform

    if extra:
        for k, v in extra.items():
            if k in ("MODAL_TOKEN_ID", "MODAL_TOKEN_SECRET", "AWS_SECRET_ACCESS_KEY",
                     "AWS_ACCESS_KEY_ID", "HUGGING_FACE_HUB_TOKEN", "HF_TOKEN",
                     "OPENAI_API_KEY", "Authorization"):
                raise ValueError(f"refusing to forward credential-like key {k!r}")
            environment[k] = v

    return environment


def assert_no_credential_leak(env: Mapping[str, str], *, planted: Mapping[str, str]) -> None:
    """Test helper: ensure planted credential keys did not enter child env."""
    for key in planted:
        if key in env:
            raise AssertionError(f"credential key leaked into child env: {key}")
