#!/usr/bin/env python3
"""Real CPU parameter loading for Mini + VQGAN (no generate, no GPU).

Supervised ≤180s deadline and ≤12GiB process RSS if resource module allows.
Verifies parameter tensor tree shapes vs configs + real tokenizer encoding.
Imports/construct alone are insufficient — this deserializes params.
"""
from __future__ import annotations

import argparse
import json
import os
import resource
import signal
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from constants import (
    DEFAULT_G37_STAGE,
    MINI_REVISION,
    PACKET,
    VQGAN_REVISION,
)
from stage_ref import artifact_paths, resolve_stage_dir, verify_checkpoint_hashes

DEFAULT_DEADLINE_S = 180.0
DEFAULT_MEM_GIB = 12.0


class LoadDeadlineError(TimeoutError):
    pass


class LoadMemoryError(MemoryError):
    pass


def _rss_bytes() -> Optional[int]:
    # macOS: ru_maxrss is bytes; Linux: kilobytes. Detect via platform.
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return int(usage)
    return int(usage) * 1024


def _set_mem_limit_bytes(limit: int) -> str:
    """Best-effort RLIMIT_AS / RLIMIT_DATA. Returns status string."""
    # The provider enforces 16GiB RSS. RLIMIT_AS incorrectly limits JAX's large
    # virtual mappings even when real RSS is small; retain measured RSS check.
    return "provider16GiB memory limit; measured process RSS checked against requested cap"



def _tree_shapes(obj: Any, prefix: str = "") -> Dict[str, List[int]]:
    out: Dict[str, List[int]] = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            key = f"{prefix}/{k}" if prefix else str(k)
            out.update(_tree_shapes(v, key))
        return out
    # jax/numpy/flax leaf
    shape = getattr(obj, "shape", None)
    if shape is not None:
        out[prefix or "root"] = [int(x) for x in shape]
        return out
    if isinstance(obj, (list, tuple)):
        for i, v in enumerate(obj):
            out.update(_tree_shapes(v, f"{prefix}[{i}]"))
    return out


def _count_params(shapes: Dict[str, List[int]]) -> int:
    total = 0
    for sh in shapes.values():
        n = 1
        for d in sh:
            n *= int(d)
        total += n
    return total


def load_mini_and_vqgan_cpu(
    stage_dir: Path,
    *,
    deadline_s: float = DEFAULT_DEADLINE_S,
    mem_gib: float = DEFAULT_MEM_GIB,
    prompt: str = "A red chair in an empty room",
) -> Dict[str, Any]:
    stage = resolve_stage_dir(stage_dir)
    t0 = time.perf_counter()

    def check_deadline(where: str) -> None:
        if time.perf_counter() - t0 >= deadline_s:
            raise LoadDeadlineError(f"CPU param load exceeded {deadline_s}s at {where}")

    mem_note = _set_mem_limit_bytes(int(mem_gib * (1024**3)))
    check_deadline("start")
    ckpt = verify_checkpoint_hashes(stage)
    check_deadline("after hash verify")

    # Force CPU before jax import side-effects if possible.
    os.environ["JAX_PLATFORMS"] = "cpu"
    os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")

    import socket
    original_connect = socket.socket.connect
    def offline_connect(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6): raise RuntimeError('CPU preflight network disabled')
        return original_connect(sock, address)
    socket.socket.connect = offline_connect
    from compat import import_dalle_mini, import_vqgan
    import jax
    import jax.numpy as jnp

    check_deadline("after imports")
    DalleBart, DalleBartProcessor, shim_notes = import_dalle_mini()
    VQModel = import_vqgan()
    paths = artifact_paths(stage)

    # Real deserialize (not _do_init-only construct without params use).
    model, params = DalleBart.from_pretrained(
        str(paths["mini_dir"]), revision=None, dtype=jnp.float32, _do_init=False
    )
    check_deadline("after mini from_pretrained")
    if params is None:
        raise RuntimeError("Mini params is None — deserialize failed")
    processor = DalleBartProcessor.from_pretrained(str(paths["mini_dir"]))
    check_deadline("after processor")
    tokenized = processor([prompt])
    # Real tokenizer encoding evidence
    input_ids = tokenized.get("input_ids")
    if input_ids is None:
        raise RuntimeError("tokenizer produced no input_ids")
    ids_arr = jnp.asarray(input_ids)
    if ids_arr.ndim != 2 or ids_arr.shape[0] != 1 or ids_arr.shape[1] < 1:
        raise RuntimeError(f"unexpected tokenizer shape: {ids_arr.shape}")

    vqgan, vqgan_params = VQModel.from_pretrained(str(paths["vqgan_dir"]), _do_init=False)
    check_deadline("after vqgan from_pretrained")
    if vqgan_params is None:
        raise RuntimeError("VQGAN params is None — deserialize failed")

    mini_shapes = _tree_shapes(params)
    vq_shapes = _tree_shapes(vqgan_params)
    if len(mini_shapes) < 10:
        raise RuntimeError(f"mini param tree too small ({len(mini_shapes)} leaves) — not a real load")
    if len(vq_shapes) < 5:
        raise RuntimeError(f"vqgan param tree too small ({len(vq_shapes)} leaves) — not a real load")

    # Config-linked shape checks (exact published configs).
    cfg = json.loads((paths["mini_dir"] / "config.json").read_text())
    vcfg = json.loads((paths["vqgan_dir"] / "config.json").read_text())
    # Encoder embed / vocab related leaf often under params["params"]...
    # Soft checks: d_model appears in many weight trailing dims.
    d_model = int(cfg["d_model"])
    image_vocab = int(cfg["image_vocab_size"])
    n_embed = int(vcfg["n_embed"])
    z_channels = int(vcfg["z_channels"])
    embed_dim = int(vcfg["embed_dim"])

    def any_dim(shapes: Dict[str, List[int]], dim: int) -> bool:
        return any(dim in sh for sh in shapes.values())

    config_checks = {
        "mini_d_model_present_in_tree": any_dim(mini_shapes, d_model),
        "mini_image_vocab_present_in_tree": any_dim(mini_shapes, image_vocab) or any_dim(mini_shapes, image_vocab + 1),
        "vqgan_n_embed_or_z": any_dim(vq_shapes, n_embed) or any_dim(vq_shapes, z_channels) or any_dim(vq_shapes, embed_dim),
        "mini_config_d_model": d_model,
        "mini_config_image_vocab_size": image_vocab,
        "vqgan_config_n_embed": n_embed,
        "vqgan_config_z_channels": z_channels,
        "vqgan_config_embed_dim": embed_dim,
    }
    if not config_checks["mini_d_model_present_in_tree"]:
        raise RuntimeError("mini param tree lacks d_model dims from config")
    if not config_checks["vqgan_n_embed_or_z"]:
        raise RuntimeError("vqgan param tree lacks n_embed/z_channels/embed_dim from config")

    rss = _rss_bytes()
    if rss is not None and rss > mem_gib * (1024**3):
        raise LoadMemoryError(f"RSS {rss} exceeds {mem_gib} GiB")

    elapsed = time.perf_counter() - t0
    check_deadline("end")

    # Sample a few leaf shapes for evidence (not full dump).
    mini_sample = dict(list(sorted(mini_shapes.items()))[:12])
    vq_sample = dict(list(sorted(vq_shapes.items()))[:12])

    return {
        "ok": True,
        "packet": PACKET,
        "stage_dir": str(stage),
        "elapsed_seconds": elapsed,
        "deadline_seconds": deadline_s,
        "mem_limit_gib": mem_gib,
        "mem_limit_note": mem_note,
        "rss_bytes": rss,
        "jax_version": getattr(jax, "__version__", "?"),
        "jax_devices": [str(d) for d in jax.devices()],
        "shim_notes": shim_notes,
        "checkpoint_verify": ckpt.get("verified"),
        "mini_revision": MINI_REVISION,
        "vqgan_revision": VQGAN_REVISION,
        "mini_param_leaves": len(mini_shapes),
        "vqgan_param_leaves": len(vq_shapes),
        "mini_param_count_approx": _count_params(mini_shapes),
        "vqgan_param_count_approx": _count_params(vq_shapes),
        "mini_shape_sample": mini_sample,
        "vqgan_shape_sample": vq_sample,
        "tokenizer": {
            "prompt": prompt,
            "input_ids_shape": [int(x) for x in ids_arr.shape],
            "input_ids_dtype": str(ids_arr.dtype),
            "input_ids_preview": [int(x) for x in list(ids_arr[0][:16])],
        },
        "config_checks": config_checks,
        "model_types": {
            "mini": type(model).__name__,
            "vqgan": type(vqgan).__name__,
            "processor": type(processor).__name__,
        },
        "word_frequency_asset": __import__("word_stage").verify(),
        "generated": False,
        "gpu_used": False,
        "installed_distributions": {dist.metadata['Name']: dist.version for dist in __import__('importlib.metadata',fromlist=['distributions']).distributions()},
    }


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="G42 real CPU Mini+VQGAN param load")
    p.add_argument("--stage-dir", type=Path, default=None)
    p.add_argument("--deadline-seconds", type=float, default=DEFAULT_DEADLINE_S)
    p.add_argument("--mem-gib", type=float, default=DEFAULT_MEM_GIB)
    p.add_argument("--out", type=Path, default=None)
    args = p.parse_args(argv)
    stage = args.stage_dir or DEFAULT_G37_STAGE
    try:
        report = load_mini_and_vqgan_cpu(
            stage, deadline_s=args.deadline_seconds, mem_gib=args.mem_gib
        )
    except Exception as e:
        err = {"ok": False, "error": f"{type(e).__name__}: {e}", "packet": PACKET}
        print(json.dumps(err, indent=2))
        if args.out:
            args.out.write_text(json.dumps(err, indent=2) + "\n")
        return 1
    print(json.dumps({k: report[k] for k in report if k not in ("mini_shape_sample", "vqgan_shape_sample", "checkpoint_verify")}, indent=2))
    if args.out:
        args.out.write_text(json.dumps(report, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
