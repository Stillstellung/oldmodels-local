"""Just enough of the `modal` module for the worker wrappers to import.

The per-model wrappers in services/workers/*/modal_runtime.py are worth reusing
verbatim: they own the deadline arithmetic, the subprocess isolation, the
receipt envelope and the result layout, and any reimplementation would be a
second thing to keep in step with the verifiers. All they need from Modal at
import time is `is_local()` plus, inside `if modal.is_local():` blocks that
therefore never run here, an image builder.

Nothing here talks to Modal. Anything that would actually need the provider
raises, so a mistake surfaces immediately instead of silently doing nothing.
"""
from __future__ import annotations

import sys
from types import ModuleType
from typing import Any


class _Unavailable:
    """Attribute access is fine; calling is not. Image recipes are build-time
    concerns and are expressed as Dockerfiles in this deployment."""

    def __init__(self, path: str) -> None:
        self._path = path

    def __getattr__(self, name: str) -> "_Unavailable":
        return _Unavailable(f"{self._path}.{name}")

    def __call__(self, *args: Any, **kwargs: Any):
        raise RuntimeError(
            f"{self._path} is not available: this worker runs on Kubernetes, "
            "and image construction happens in a Dockerfile at build time")


class StubVolume:
    """Stands in for a modal.Volume. Results land on a mounted PVC, so a commit
    is a no-op, but the wrappers call it and the call site should stay unchanged."""

    def __init__(self) -> None:
        self.commits = 0

    def commit(self) -> None:
        self.commits += 1

    def reload(self) -> None:
        pass


def install() -> ModuleType:
    """Register the shim as `modal` before any worker module is imported."""
    existing = sys.modules.get("modal")
    if isinstance(existing, ModuleType) and getattr(existing, "_oldmodels_shim", False):
        return existing
    module = ModuleType("modal")
    module._oldmodels_shim = True
    module.is_local = lambda: False
    for name in ("Image", "App", "Volume", "Secret", "Function", "FunctionCall",
                 "Period", "Cron", "fastapi_endpoint", "Client"):
        setattr(module, name, _Unavailable(f"modal.{name}"))
    sys.modules["modal"] = module
    return module
