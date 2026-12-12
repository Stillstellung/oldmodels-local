#!/usr/bin/env python3
"""Supervised native JAX worker for G39 — invoked by runtime._run_native_supervised.

Reads request.json + meta.json; writes images + worker_result.json under output_dir.
Exits non-zero on failure (parent cleans success receipts).
Expects credential-free allowlisted env from parent (never inherits secrets).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: native_worker.py request.json meta.json", file=sys.stderr)
        return 2
    request = json.loads(Path(sys.argv[1]).read_text())
    meta = json.loads(Path(sys.argv[2]).read_text())

    # Expected-job binding: reject mismatched identities in child.
    if request.get("run_id") != meta.get("expected_run_id"):
        print("run_id mismatch vs expected job", file=sys.stderr)
        return 3
    if request.get("attempt_id") != meta.get("expected_attempt_id"):
        print("attempt_id mismatch vs expected job", file=sys.stderr)
        return 3
    if int(request.get("image_count", -1)) != int(meta.get("expected_image_count", -2)):
        print("image_count mismatch vs expected job", file=sys.stderr)
        return 3

    stage_dir = Path(meta["stage_dir"])
    output_dir = Path(meta["output_dir"])
    seeds = list(meta["seeds"])
    require_gpu = bool(meta.get("require_gpu", True))
    output_dir.mkdir(parents=True, exist_ok=True)

    import runtime as rt

    (
        image_paths,
        load_seconds,
        compile_seconds,
        inference_seconds,
        device,
        framework,
        deviations,
        _checkpoint_verify,
    ) = rt._try_jax_backend(
        request, output_dir, seeds, stage_dir, require_gpu=require_gpu
    )

    expected = [f"{lab}.png" for lab in rt.grid_order_labels(int(request["image_count"]))]
    names = [p.name for p in image_paths]
    if names != expected:
        print(f"output names {names} != {expected}", file=sys.stderr)
        return 4

    result = {
        "image_names": names,
        "load_seconds": load_seconds,
        "compile_seconds": compile_seconds,
        "inference_seconds": inference_seconds,
        "device": device,
        "framework": framework,
        "deviations": deviations,
        "run_id": request["run_id"],
        "attempt_id": request["attempt_id"],
    }
    (output_dir / "worker_result.json").write_text(json.dumps(result, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as e:
        print(f"native_worker error: {e}", file=sys.stderr)
        raise SystemExit(1)
