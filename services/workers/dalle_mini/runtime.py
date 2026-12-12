#!/usr/bin/env python3
"""DALL·E Mini run() adapter — G42 serving package (from G39) (Mini only; not Mega / Craiyon).

C028 hardenings vs G37:
- Credential allowlist for supervised child (never **os.environ)
- Explicit GPU JAX_PLATFORMS on serving path; no CPU fallback
- Final deadline check after native output / before success receipt
- Exact output cardinality + full PNG CRC/IDAT validation
- Production model_id allowlist excludes fixture identities
- Temp workdirs cleaned; publication margin reserved
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple, Union

from child_env import build_child_env
from constants import (
    ALLOWED_IMAGE_COUNTS,
    ALLOWED_REQUEST_KEYS,
    EXPECTED_HEIGHT,
    EXPECTED_WIDTH,
    FRAMEWORK_PINS,
    GRID_LABELS_FOUR,
    ID_PATTERN,
    MINI_REPO_ID,
    MINI_REVISION,
    MINI_WEIGHT_FILE,
    MINI_WEIGHT_PUBLISHED_SHA256,
    PACKET,
    PRODUCTION_MODEL_IDS,
    PROMPT_MAX_CODEPOINTS,
    PUBLICATION_MARGIN_SECONDS,
    SAMPLING_DEFAULTS,
    SEED_MAX,
    SEED_MIN,
    TEST_MODEL_IDS,
    TRANSPORT_SINGLE_PNG_NAME,
    VQGAN_JAX_COMMIT,
    VQGAN_LICENSE,
    VQGAN_REPO_ID,
    VQGAN_REVISION,
    VQGAN_WEIGHT_FILE,
    VQGAN_WEIGHT_PUBLISHED_SHA256,
)
from errors import (
    ArtifactError,
    DeadlineError,
    GpuConfigError,
    ModelIdError,
    RequestValidationError,
    SupervisedTimeoutError,
)
from png_validate import validate_png_rgb_256, write_png_rgb
from stage_ref import (
    artifact_paths,
    g37_stage_reference_note,
    published_weight_hashes,
    verify_checkpoint_hashes,
    weights_present,
)

PathLike = Union[str, Path]
BackendFn = Callable[[Dict[str, Any], Path, List[int]], List[Path]]
_ID_RE = re.compile(ID_PATTERN)


def _parse_deadline_iso(deadline_at: str) -> datetime:
    if not isinstance(deadline_at, str) or not deadline_at.strip():
        raise RequestValidationError("deadline_at must be a non-empty UTC ISO string")
    s = deadline_at.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError as e:
        raise RequestValidationError(f"deadline_at not parseable: {deadline_at!r}") from e
    if dt.tzinfo is None:
        raise RequestValidationError("deadline_at must be timezone-aware UTC ISO string")
    return dt.astimezone(timezone.utc)


def deadline_to_epoch(deadline_at: Union[str, int, float]) -> float:
    """Accept ISO string (G37 style) or absolute epoch seconds (Modal style)."""
    if isinstance(deadline_at, bool):
        raise RequestValidationError("deadline_at must not be bool")
    if isinstance(deadline_at, (int, float)):
        if not (deadline_at == deadline_at) or deadline_at <= 0:  # NaN/non-positive
            raise RequestValidationError("deadline_at epoch must be finite positive")
        return float(deadline_at)
    return _parse_deadline_iso(deadline_at).timestamp()


def check_deadline(
    deadline_at: Union[str, int, float],
    *,
    when: Optional[float] = None,
    where: str = "",
) -> None:
    now = when if when is not None else time.time()
    deadline = deadline_to_epoch(deadline_at)
    if now >= deadline:
        raise DeadlineError(
            f"deadline_at {deadline} already passed at {now}"
            + (f" ({where})" if where else "")
        )


def assert_mini_only(model_id: Optional[str], *, production: bool = False) -> None:
    if model_id is None:
        raise ModelIdError("model_id is required and must be an exact Mini allowlist identity")
    mid = str(model_id).strip().lower()
    allowed = PRODUCTION_MODEL_IDS if production else (PRODUCTION_MODEL_IDS | TEST_MODEL_IDS)
    if mid not in allowed:
        raise ModelIdError(
            f"rejected model_id={model_id!r}: allowlist {sorted(allowed)}; "
            "Mini ≠ Mega ≠ Craiyon"
        )


def validate_request(request: Dict[str, Any], *, production: bool = False) -> Dict[str, Any]:
    if not isinstance(request, dict):
        raise RequestValidationError("request must be a dict")
    unknown = sorted(set(request.keys()) - ALLOWED_REQUEST_KEYS)
    if unknown:
        raise RequestValidationError(f"unrecognized request fields: {unknown}")

    required = ("run_id", "attempt_id", "prompt", "seed", "deadline_at", "image_count", "model_id")
    missing = [k for k in required if k not in request]
    if missing:
        raise RequestValidationError(f"request missing keys: {missing}")

    for key in ("run_id", "attempt_id"):
        val = request[key]
        if not isinstance(val, str) or not _ID_RE.match(val):
            raise RequestValidationError(f"{key} must match {ID_PATTERN} (got {val!r})")

    prompt = request["prompt"]
    if not isinstance(prompt, str):
        raise RequestValidationError("prompt must be a string")
    if len(prompt) > PROMPT_MAX_CODEPOINTS:
        raise RequestValidationError(f"prompt exceeds {PROMPT_MAX_CODEPOINTS} Unicode code points")
    if not any(not ch.isspace() for ch in prompt):
        raise RequestValidationError("prompt must contain non-whitespace")

    seed = request["seed"]
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise RequestValidationError("seed must be an int (not bool)")
    if seed < SEED_MIN or seed > SEED_MAX:
        raise RequestValidationError(f"seed must be in [{SEED_MIN}, {SEED_MAX}]")

    image_count = request["image_count"]
    if isinstance(image_count, bool) or not isinstance(image_count, int):
        raise RequestValidationError("image_count must be an int (not bool)")
    if image_count not in ALLOWED_IMAGE_COUNTS:
        raise RequestValidationError(
            f"image_count must be in {sorted(ALLOWED_IMAGE_COUNTS)}, got {image_count}"
        )

    assert_mini_only(request.get("model_id"), production=production)
    deadline_to_epoch(request["deadline_at"])
    return request


def prng_seeds_for_images(seed: int, image_count: int) -> List[int]:
    """seed_i = (seed + i) % 2**32 for i in [0, image_count)."""
    return [int((seed + i) % (2**32)) for i in range(image_count)]


def grid_order_labels(image_count: int) -> List[str]:
    if image_count == 1:
        return ["image_00"]
    if image_count == 4:
        return list(GRID_LABELS_FOUR)
    raise ValueError(image_count)


def fixture_backend(request: Dict[str, Any], output_dir: Path, seeds: List[int]) -> List[Path]:
    """Deterministic fake 256×256 PNGs — TEST INJECTION ONLY (via _backend=)."""
    w = SAMPLING_DEFAULTS["output_width"]
    h = SAMPLING_DEFAULTS["output_height"]
    labels = grid_order_labels(len(seeds))
    paths: List[Path] = []
    prompt = request["prompt"]
    for label, s in zip(labels, seeds):
        material = f"{s}:{prompt}:{label}".encode("utf-8")
        digest = hashlib.sha256(material).digest()
        buf = bytearray()
        block = digest
        while len(buf) < w * h * 3:
            block = hashlib.sha256(block + material).digest()
            buf.extend(block)
        rgb = bytes(buf[: w * h * 3])
        out = output_dir / f"{label}.png"
        write_png_rgb(out, w, h, rgb)
        paths.append(out)
    return paths


def _local_hash_or_none(path: Path) -> Optional[str]:
    if not path.is_file():
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            b = f.read(1024 * 1024)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def _image_records(image_paths: Sequence[Path], seeds: Sequence[int]) -> List[Dict[str, Any]]:
    labels = grid_order_labels(len(seeds))
    records: List[Dict[str, Any]] = []
    for label, path, seed in zip(labels, image_paths, seeds):
        w, h, nbytes = validate_png_rgb_256(path)
        raw = path.read_bytes()
        records.append(
            {
                "label": label,
                "filename": path.name,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "bytes": nbytes,
                "width": w,
                "height": h,
                "seed": int(seed),
            }
        )
    return records


def build_receipt(
    request: Dict[str, Any],
    *,
    image_paths: Sequence[Path],
    seeds: Sequence[int],
    load_seconds: float,
    compile_seconds: float,
    inference_seconds: float,
    device: str,
    framework: Dict[str, Any],
    backend_name: str,
    stage_dir: Optional[Path],
    deviations: List[str],
    checkpoint_verify: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    mini_weight_local = None
    vqgan_weight_local = None
    if checkpoint_verify and checkpoint_verify.get('verified') is True:
        # These hashes came from the full pre-deserialization verification in this
        # same run. The unprivileged child cannot mutate the baked image weights.
        mini_weight_local = checkpoint_verify['artifacts']['mini']['local_sha256']
        vqgan_weight_local = checkpoint_verify['artifacts']['vqgan']['local_sha256']
    elif stage_dir is not None:
        # Non-production fixture callers may not have a checkpoint attestation.
        paths = artifact_paths(stage_dir)
        mini_weight_local = _local_hash_or_none(paths["mini_dir"] / MINI_WEIGHT_FILE)
        vqgan_weight_local = _local_hash_or_none(paths["vqgan_dir"] / VQGAN_WEIGHT_FILE)

    labels = grid_order_labels(len(seeds))
    images = _image_records(image_paths, seeds)
    return {
        "packet": PACKET,
        "run_id": request["run_id"],
        "attempt_id": request["attempt_id"],
        "prompt": request["prompt"],
        "seed": request["seed"],
        "image_count": request["image_count"],
        "model_id": request["model_id"],
        "model": {
            "repo_id": MINI_REPO_ID,
            "revision": MINI_REVISION,
            "weight_file": MINI_WEIGHT_FILE,
            "published_sha256": MINI_WEIGHT_PUBLISHED_SHA256,
            "local_sha256": mini_weight_local,
            "config_pin": MINI_REVISION,
            "tokenizer_pin": MINI_REVISION,
        },
        "decoder": {
            "repo_id": VQGAN_REPO_ID,
            "revision": VQGAN_REVISION,
            "weight_file": VQGAN_WEIGHT_FILE,
            "published_sha256": VQGAN_WEIGHT_PUBLISHED_SHA256,
            "local_sha256": vqgan_weight_local,
            "license": VQGAN_LICENSE,
            "vqgan_jax_commit": VQGAN_JAX_COMMIT,
            "license_note": (
                "HF VQGAN JAX port empty/missing license metadata; "
                "Heidelberg CompVis original weight license unresolved (G01)."
            ),
        },
        "sampling": dict(SAMPLING_DEFAULTS),
        "sampling_source": (
            "borisdayma/dalle-mini tools/inference/inference_pipeline.ipynb "
            "(gen_top_k/gen_top_p/temperature=None; cond_scale=10.0; 256×256 decode)"
        ),
        "framework_pins": dict(FRAMEWORK_PINS),
        "prng_policy": {
            "request_seed": request["seed"],
            "per_image_seeds": list(seeds),
            "derivation": "seed_i = (seed + i) % 2**32 for i in [0, image_count)",
            "grid_order": labels,
            "grid_order_note": (
                "image_count=4 → row-major 2×2 (TL,TR,BL,BR); four independent samples"
            ),
            "dtype": "float32",
            "api_signatures": {
                "jax.random.PRNGKey": "PRNGKey(seed: int) -> KeyArray",
                "DalleBart.generate": (
                    "generate(**tokenized, prng_key=key, params=params, "
                    "top_k=..., top_p=..., temperature=..., condition_scale=...)"
                ),
                "VQModel.decode_code": "decode_code(indices, params=vqgan_params)",
            },
        },
        "framework": framework,
        "device": device,
        "timings": {
            "load_seconds": load_seconds,
            "compile_seconds": compile_seconds,
            "inference_seconds": inference_seconds,
            "total_seconds": load_seconds + compile_seconds + inference_seconds,
            "timing_note": (
                "load_seconds = from_pretrained wall time; "
                "compile_seconds = explicit XLA warmup if separated, else 0 "
                "(first generate may include compile inside inference_seconds); "
                "inference_seconds = generate+decode wall time"
            ),
        },
        "backend": backend_name,
        "images": images,
        "transport_png": TRANSPORT_SINGLE_PNG_NAME if request["image_count"] == 1 else None,
        "multi_output_note": (
            None
            if request["image_count"] == 1
            else (
                "Shared transport currently reads one PNG; four-output support is "
                "implemented in-candidate — see multi-output-contract.md (do not edit shared contracts)."
            )
        ),
        "checkpoint_verify": checkpoint_verify,
        "published_weight_hashes": published_weight_hashes(),
        "stage_reference": g37_stage_reference_note(stage_dir) if stage_dir else None,
        "deviations": deviations,
        "network_at_inference": False,
        "output_review": {
            "status": "not_reviewed_in_runtime",
            "hook": "run_to_volume.require_external_review",
            "note": (
                "Runtime does not approve outputs. run_to_volume requires an injected "
                "fail-closed external review_hook before any success publish; "
                "absence/rejection/timeout/hash mismatch publishes nothing."
            ),
            "policy_allowed": False,
        },
        "created_at": datetime.now(timezone.utc).isoformat(),
    }


def _cleanup_failure_outputs(output_dir: Path) -> None:
    receipt = output_dir / "receipt.json"
    if receipt.is_file():
        receipt.unlink()
    for p in output_dir.glob("image_*.png"):
        try:
            p.unlink()
        except OSError:
            pass
    transport = output_dir / TRANSPORT_SINGLE_PNG_NAME
    if transport.is_file():
        try:
            transport.unlink()
        except OSError:
            pass


def _require_exact_outputs(
    image_paths: Sequence[Path],
    expected_count: int,
) -> List[Path]:
    if len(image_paths) != expected_count:
        raise ArtifactError(
            f"exact output count required: got {len(image_paths)}, want {expected_count}; "
            "empty/partial native output is not success"
        )
    labels = grid_order_labels(expected_count)
    checked: List[Path] = []
    for label, path in zip(labels, image_paths):
        if path.name != f"{label}.png":
            raise ArtifactError(f"unexpected output basename {path.name!r}, want {label}.png")
        validate_png_rgb_256(path)
        checked.append(path)
    return checked


def _try_jax_backend(
    request: Dict[str, Any],
    output_dir: Path,
    seeds: List[int],
    stage_dir: Path,
    *,
    require_gpu: bool = True,
) -> Tuple[List[Path], float, float, float, str, Dict[str, Any], List[str], Dict[str, Any]]:
    """Load staged Mini+VQGAN after full hash verify and generate."""
    deviations: List[str] = []
    checkpoint_verify = verify_checkpoint_hashes(stage_dir)

    import jax  # type: ignore
    import jax.numpy as jnp  # type: ignore

    if require_gpu:
        platforms = [d.platform for d in jax.devices()]
        if not platforms or platforms[0] not in ("gpu", "cuda"):
            raise GpuConfigError(
                f"GPU required for serving path; jax.devices platforms={platforms}; "
                "no CPU generation fallback"
            )

    try:
        from compat import import_dalle_mini, import_vqgan

        DalleBart, DalleBartProcessor, shim_notes = import_dalle_mini()
        VQModel = import_vqgan()
        deviations.extend(shim_notes)
    except ImportError as e:
        raise ArtifactError(
            f"dalle_mini/vqgan_jax not importable after compat shims: {e}. "
            "Install per requirements.txt / environment.md"
        ) from e

    paths = artifact_paths(stage_dir)
    mini_dir = paths["mini_dir"]
    vqgan_dir = paths["vqgan_dir"]

    t0 = time.perf_counter()
    model, params = DalleBart.from_pretrained(
        str(mini_dir), revision=None, dtype=jnp.float32, _do_init=False
    )
    processor = DalleBartProcessor.from_pretrained(str(mini_dir))
    vqgan, vqgan_params = VQModel.from_pretrained(str(vqgan_dir), _do_init=False)
    if require_gpu:
        # Transformers deliberately deserializes Flax arrays on CPU. The author
        # notebook replicates its trees to accelerators; this single-device path
        # commits both original trees to the required default GPU explicitly.
        gpu = jax.devices()[0]
        params = jax.tree_util.tree_map(lambda leaf: jax.device_put(leaf, gpu), params)
        vqgan_params = jax.tree_util.tree_map(lambda leaf: jax.device_put(leaf, gpu), vqgan_params)
        deviations.append('Original Flax CPU deserialization followed by explicit single-GPU parameter placement')
    load_seconds = time.perf_counter() - t0
    compile_seconds = 0.0

    check_deadline(request["deadline_at"], where="after load, before generate")

    t1 = time.perf_counter()
    from tokenizer import normalize_and_count
    prompt_attestation = normalize_and_count(processor, request["prompt"])
    if prompt_attestation['token_count_including_special'] > 64:
        raise RequestValidationError('Prompt exceeds original 64-token limit; truncation refused')
    # Already normalized with the original algorithm; do not normalize twice.
    processor.normalize_text = False
    tokenized = processor([prompt_attestation['normalized_prompt']])
    deviations.append('Original text normalizer with fixed preprocessing RNG seed 0; reject beyond 64 tokens')
    image_paths: List[Path] = []
    labels = grid_order_labels(len(seeds))
    top_k = SAMPLING_DEFAULTS["top_k"]
    top_p = SAMPLING_DEFAULTS["top_p"]
    temperature = SAMPLING_DEFAULTS["temperature"]
    cond_scale = SAMPLING_DEFAULTS["condition_scale"]

    for label, s in zip(labels, seeds):
        check_deadline(request["deadline_at"], where=f"before generate {label}")
        key = jax.random.PRNGKey(s)
        encoded = model.generate(
            **tokenized,
            prng_key=key,
            params=params,
            top_k=top_k,
            top_p=top_p,
            temperature=temperature,
            condition_scale=cond_scale,
        )
        indices = encoded.sequences[..., 1:]
        decoded = vqgan.decode_code(indices, params=vqgan_params)
        decoded = decoded.clip(0.0, 1.0).reshape((-1, 256, 256, 3))[0]
        import numpy as np  # type: ignore

        if not np.isfinite(np.asarray(decoded)).all():
            raise ArtifactError("Non-finite decoded Mini output")
        arr = (np.asarray(decoded) * 255).astype("uint8")
        out = output_dir / f"{label}.png"
        write_png_rgb(out, 256, 256, arr.tobytes())
        image_paths.append(out)

    inference_seconds = time.perf_counter() - t1
    device = str(jax.devices()[0]) if jax.devices() else "unknown"
    framework = {
        "jax": getattr(jax, "__version__", "unknown"),
        "device_count": int(jax.device_count()),
        "pins": dict(FRAMEWORK_PINS),
    }
    deviations.append(
        "production JAX path used local staged dirs; no Hub access at inference; "
        "full SHA256 verified before deserialize; dtype=float32"
    )
    return (
        image_paths,
        load_seconds,
        compile_seconds,
        inference_seconds,
        device,
        framework,
        deviations,
        checkpoint_verify,
    )


def _seconds_until_deadline(deadline_at: Union[str, int, float], *, margin: float = PUBLICATION_MARGIN_SECONDS) -> float:
    return max(0.0, deadline_to_epoch(deadline_at) - time.time() - margin)


def _run_native_supervised(
    request: Dict[str, Any],
    output_dir: Path,
    seeds: List[int],
    stage_dir: Path,
    *,
    require_gpu: bool = True,
    jax_platforms: Optional[str] = None,
) -> Tuple[List[Path], float, float, float, str, Dict[str, Any], List[str], Dict[str, Any]]:
    """Run native JAX generate in a supervised subprocess with hard deadline kill."""
    checkpoint_verify = verify_checkpoint_hashes(stage_dir)
    check_deadline(request["deadline_at"], where="before supervised spawn")

    work = Path(tempfile.mkdtemp(prefix="g42-native-"))
    try:
        req_path = work / "request.json"
        meta_path = work / "meta.json"
        out_sub = work / "out"
        out_sub.mkdir()
        req_path.write_text(json.dumps(request))
        meta_path.write_text(
            json.dumps(
                {
                    "stage_dir": str(stage_dir),
                    "output_dir": str(out_sub),
                    "seeds": seeds,
                    "require_gpu": require_gpu,
                    "expected_run_id": request["run_id"],
                    "expected_attempt_id": request["attempt_id"],
                    "expected_image_count": request["image_count"],
                }
            )
        )

        child_env = build_child_env(
            work,
            jax_platforms=jax_platforms,
            require_gpu=require_gpu,
            extra={"PYTHONPATH": str(Path(__file__).resolve().parent)},
        )

        worker = Path(__file__).resolve().parent / "native_worker.py"
        timeout = _seconds_until_deadline(request["deadline_at"])
        if timeout <= 0:
            raise DeadlineError("no time remaining for supervised native work after publication margin")
        timeout = max(timeout, 0.05)
        cmd = [sys.executable, str(worker), str(req_path), str(meta_path)]

        process = subprocess.Popen(
            cmd,
            cwd=str(Path(__file__).resolve().parent),
            env=child_env,
            start_new_session=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            stdout, stderr = process.communicate(timeout=timeout)
        except subprocess.TimeoutExpired as e:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            _cleanup_failure_outputs(output_dir)
            raise SupervisedTimeoutError(
                f"native JAX subprocess exceeded deadline ({timeout:.1f}s); no success receipt"
            ) from e

        if process.returncode != 0:
            _cleanup_failure_outputs(output_dir)
            raise ArtifactError(
                f"native JAX worker failed (code={process.returncode}): "
                f"{(stderr or stdout or '')[-2000:]}"
            )

        # Final deadline check AFTER native output, BEFORE copying success artifacts.
        check_deadline(request["deadline_at"], where="after native output, before commit")

        result_path = out_sub / "worker_result.json"
        if not result_path.is_file():
            _cleanup_failure_outputs(output_dir)
            raise ArtifactError("native worker produced no result json; no success receipt")

        result = json.loads(result_path.read_text())
        expected_names = [f"{lab}.png" for lab in grid_order_labels(int(request["image_count"]))]
        got_names = list(result.get("image_names") or [])
        if got_names != expected_names:
            _cleanup_failure_outputs(output_dir)
            raise ArtifactError(
                f"native worker image_names {got_names} != expected {expected_names}"
            )

        image_paths: List[Path] = []
        for name in expected_names:
            src = out_sub / name
            if not src.is_file():
                _cleanup_failure_outputs(output_dir)
                raise ArtifactError(f"native worker missing output {name}")
            dest = output_dir / name
            dest.write_bytes(src.read_bytes())
            image_paths.append(dest)

        image_paths = _require_exact_outputs(image_paths, int(request["image_count"]))

        # Another deadline gate after PNG validation / rehash work.
        check_deadline(request["deadline_at"], where="after PNG validation, before receipt")

        return (
            image_paths,
            float(result.get("load_seconds", 0.0)),
            float(result.get("compile_seconds", 0.0)),
            float(result.get("inference_seconds", 0.0)),
            str(result.get("device", "unknown")),
            dict(result.get("framework") or {}),
            list(result.get("deviations") or [])
            + ["native path ran under supervised subprocess deadline + allowlisted env"],
            checkpoint_verify,
        )
    finally:
        shutil.rmtree(str(work), ignore_errors=True)


def run(
    request: dict,
    output_dir: PathLike,
    *,
    stage_dir: Optional[PathLike] = None,
    _backend: Optional[BackendFn] = None,
    use_supervised_native: bool = True,
    require_gpu: bool = True,
    jax_platforms: Optional[str] = None,
    production: bool = False,
) -> dict:
    """Execute one Mini generation request.

    Returns ``{"images": [png paths...], "receipt": receipt_path}``.

    Production / serving: ``production=True``, ``require_gpu=True``, no ``_backend``.
    Tests may inject ``_backend=`` and set ``require_gpu=False``.
    """
    validate_request(request, production=production)
    check_deadline(request["deadline_at"], where="run() entry")

    out = Path(output_dir).expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    stale = out / "receipt.json"
    if stale.is_file():
        stale.unlink()

    seeds = prng_seeds_for_images(int(request["seed"]), int(request["image_count"]))
    deviations: List[str] = []
    stage_path = Path(stage_dir).expanduser().resolve() if stage_dir else None
    checkpoint_verify: Optional[Dict[str, Any]] = None

    load_seconds = 0.0
    compile_seconds = 0.0
    inference_seconds = 0.0
    device = "unset"
    framework: Dict[str, Any] = {"jax": None, "pins": dict(FRAMEWORK_PINS)}
    backend_name = "unset"

    try:
        if _backend is not None:
            if production:
                raise ArtifactError("production run() refuses injected _backend")
            check_deadline(request["deadline_at"], where="before injected _backend")
            t0 = time.perf_counter()
            image_paths = _backend(request, out, seeds)
            inference_seconds = time.perf_counter() - t0
            backend_name = getattr(_backend, "__name__", "custom")
            deviations.append("injected _backend used (tests / operator override only)")
            # Fixture path: synthesize a verified-looking checkpoint_verify only when
            # tests also supply stage hashes; otherwise leave None and skip pin gate
            # in receipt_verify (tests that need pins mock verify separately).
        elif stage_path is not None and weights_present(stage_path):
            check_deadline(request["deadline_at"], where="before native path")
            if use_supervised_native:
                (
                    image_paths,
                    load_seconds,
                    compile_seconds,
                    inference_seconds,
                    device,
                    framework,
                    deviations,
                    checkpoint_verify,
                ) = _run_native_supervised(
                    request,
                    out,
                    seeds,
                    stage_path,
                    require_gpu=require_gpu,
                    jax_platforms=jax_platforms,
                )
            else:
                if require_gpu:
                    # In-process serving still must not silently use CPU.
                    build_child_env(out, jax_platforms=jax_platforms, require_gpu=True)
                (
                    image_paths,
                    load_seconds,
                    compile_seconds,
                    inference_seconds,
                    device,
                    framework,
                    deviations,
                    checkpoint_verify,
                ) = _try_jax_backend(
                    request, out, seeds, stage_path, require_gpu=require_gpu
                )
            backend_name = "jax-mini-vqgan"
        else:
            raise ArtifactError(
                "weights not staged or missing; default run() refuses synthetic "
                "fixture output. Point stage_dir at G37 .stage (explicit path) or "
                "inject _backend= for tests only."
            )

        image_paths = _require_exact_outputs(image_paths, int(request["image_count"]))

        # Final deadline check before writing success receipt.
        check_deadline(request["deadline_at"], where="before success receipt")

        # For image_count=1, also publish transport name image.png (shared reader).
        if int(request["image_count"]) == 1:
            transport = out / TRANSPORT_SINGLE_PNG_NAME
            transport.write_bytes(image_paths[0].read_bytes())

        receipt = build_receipt(
            request,
            image_paths=image_paths,
            seeds=seeds,
            load_seconds=load_seconds,
            compile_seconds=compile_seconds,
            inference_seconds=inference_seconds,
            device=device,
            framework=framework,
            backend_name=backend_name,
            stage_dir=stage_path,
            deviations=deviations,
            checkpoint_verify=checkpoint_verify,
        )
        if receipt["run_id"] != request["run_id"] or receipt["attempt_id"] != request["attempt_id"]:
            raise ArtifactError("receipt identity binding failed")
        if receipt["prompt"] != request["prompt"] or receipt["seed"] != request["seed"]:
            raise ArtifactError("receipt prompt/seed must be unmodified request values")

        receipt_path = out / "receipt.json"
        receipt_path.write_text(json.dumps(receipt, indent=2) + "\n")
        return {"images": [str(p) for p in image_paths], "receipt": str(receipt_path)}
    except Exception:
        _cleanup_failure_outputs(out)
        raise


if __name__ == "__main__":
    from datetime import timedelta

    demo = {
        "run_id": "demo-run",
        "attempt_id": "demo-attempt",
        "prompt": "A red chair in an empty room",
        "seed": 42,
        "deadline_at": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
        "image_count": 1,
        "model_id": "dalle-mini",
    }
    dest = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("./_demo_out")
    print(json.dumps(run(demo, dest, _backend=fixture_backend, require_gpu=False), indent=2))
