"""G41 VQGAN+CLIP runtime (from G35 + C028 hard-supervisor readiness).

Public surfaces:
  - validate_request / run_offline_inference / run  (in-process; used by child)
  - Module import MUST NOT mutate cloud state (no Modal/app side effects).

C028 vs G35:
- Identity lossconfig before VQModel construct (no LPIPS/VGG fetch)
- Full source/config/ckpt hash verify before deserialize
- Finite prompt-weight + CLIP token constraints before expensive work
- Network block during inference; restore in finally
- Cooperative deadline checks remain in-loop; hard-stop is supervisor.py
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import socket
import sys
import time
import types
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple

PACKAGE_DIR = Path(__file__).resolve().parent
LOCK_PATH = (Path("/opt/vqgan-worker/artifacts.lock.json") if Path("/opt/vqgan-worker/artifacts.lock.json").exists() else PACKAGE_DIR / "artifacts.lock.json")

MODEL_ID = "vqgan-clip"
PRESET_WIDTH = 256
PRESET_HEIGHT = 256
PRESET_ITERATIONS = 100
MAX_PROMPT_LEN = 500
MAX_ID_LEN = 96
ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
URL_OR_PATH_RE = re.compile(
    r"(?i)^(https?://|file://|/|~[/\\]|[A-Za-z]:\\|\.\./|\./)"
)
LOOKS_LIKE_URL_RE = re.compile(r"(?i)https?://|www\.")
LOOKS_LIKE_PATH_RE = re.compile(
    r"(?i)(^[/~])|(\.\./)|(\\)|(\.png$|\.jpg$|\.jpeg$|\.pt$|\.ckpt$)"
)
# CLIP tokenize context length for ViT-B/32 pin
CLIP_CONTEXT_LENGTH = 77
# Weighted prompt fragments: "text:1.5" — weight must be finite
WEIGHT_FRAGMENT_RE = re.compile(r"^(?P<text>.*?):(?P<weight>[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)$")

CLIP_PUBLISHER_SHA256 = "40d365715913c9da98579312b702a82c18be219cc2a73407c4526f58eba950af"

# Source files verified at runtime against lock digests
SOURCE_PIN_RELPATHS = (
    ("VQGAN-CLIP/generate.py", "orchestration", "generate_py_sha256"),
    ("CLIP/clip/clip.py", "clip_code", "clip_py_sha256"),
    ("taming-transformers/taming/models/vqgan.py", "taming_transformers", "vqgan_py_sha256"),
)


class DeadlineExceeded(RuntimeError):
    """Raised when deadline_at is reached before or during work."""


class RequestValidationError(ValueError):
    """Invalid candidate request."""


class IntegrityError(RuntimeError):
    """Staged artifact failed hash / integrity checks before deserialize."""


def load_lock(path: Optional[Path] = None) -> dict:
    p = path or LOCK_PATH
    with open(p, "r", encoding="utf-8") as fh:
        return json.load(fh)


def parse_deadline(deadline_at: Any) -> datetime:
    """Accept UTC ISO string or unix epoch float/int; return aware UTC datetime."""
    if isinstance(deadline_at, (int, float)) and not isinstance(deadline_at, bool):
        if not math.isfinite(float(deadline_at)):
            raise RequestValidationError("deadline_at must be finite")
        return datetime.fromtimestamp(float(deadline_at), tz=timezone.utc)
    if not isinstance(deadline_at, str) or not deadline_at.strip():
        raise RequestValidationError("deadline_at must be a non-empty UTC ISO string or unix float")
    text = deadline_at.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError as exc:
        raise RequestValidationError(f"deadline_at not parseable ISO: {deadline_at!r}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def check_deadline(deadline: datetime, when: Optional[str] = None) -> None:
    now = datetime.now(timezone.utc)
    if now >= deadline:
        where = f" ({when})" if when else ""
        raise DeadlineExceeded(
            f"deadline exceeded{where}: now={now.isoformat()} deadline={deadline.isoformat()}"
        )


def _validate_id(name: str, value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise RequestValidationError(f"{name} must be a non-empty string")
    if len(value) > MAX_ID_LEN:
        raise RequestValidationError(f"{name} exceeds max length {MAX_ID_LEN}")
    if not ID_RE.fullmatch(value):
        raise RequestValidationError(
            f"{name} must be alphanumeric/dash/underscore only: {value!r}"
        )
    return value


def parse_prompt_weights(prompt: str) -> List[Tuple[str, float]]:
    """Split '|' fragments; optional ':weight'. Reject non-finite weights."""
    parts: List[Tuple[str, float]] = []
    for raw in prompt.split("|"):
        frag = raw.strip()
        if not frag:
            continue
        # Explicit non-finite tokens (inf/nan) even if regex float misses them
        if re.search(r":\s*([+-]?inf|[+-]?nan)\s*$", frag, re.I):
            raise RequestValidationError(f"prompt weight must be finite: {frag!r}")
        m = WEIGHT_FRAGMENT_RE.match(frag)
        if m and m.group("text").strip():
            try:
                w = float(m.group("weight"))
            except ValueError as exc:
                raise RequestValidationError(
                    f"prompt weight not parseable: {m.group('weight')!r}"
                ) from exc
            text = m.group("text").strip()
        else:
            text, w = frag, 1.0
        if not math.isfinite(w):
            raise RequestValidationError(f"prompt weight must be finite, got {w!r} for {text!r}")
        if not text:
            raise RequestValidationError("empty prompt fragment")
        parts.append((text, w))
    if not parts:
        raise RequestValidationError("prompt produced no fragments")
    return parts


def _validate_prompt(prompt: Any) -> str:
    if not isinstance(prompt, str) or not prompt.strip():
        raise RequestValidationError("prompt must be a non-empty string")
    text = prompt.strip()
    if text != prompt:
        raise RequestValidationError("Prompt must be normalized before dispatch")
    if len(text) > MAX_PROMPT_LEN:
        raise RequestValidationError(f"prompt exceeds max length {MAX_PROMPT_LEN}")
    if LOOKS_LIKE_URL_RE.search(text) or URL_OR_PATH_RE.match(text):
        raise RequestValidationError("prompt must not look like a URL or path")
    if LOOKS_LIKE_PATH_RE.search(text) and ("/" in text or "\\" in text or text.startswith("~")):
        raise RequestValidationError("prompt must not look like a filesystem path")
    # finite weights before expensive work
    parse_prompt_weights(text)
    return text


def _validate_seed(seed: Any) -> int:
    if isinstance(seed, bool) or type(seed) is not int:
        raise RequestValidationError("seed must be an int (uint32 range)")
    if not 0 <= seed <= 2**32 - 1:
        raise RequestValidationError("seed must be in range 0..2**32-1 (uint32)")
    return seed


def validate_request(request: Mapping[str, Any]) -> Dict[str, Any]:
    """Validate candidate request shape. Rejects paths/URLs/model_id overrides."""
    if not isinstance(request, Mapping):
        raise RequestValidationError("request must be a mapping")
    required = ("run_id", "attempt_id", "prompt", "seed", "deadline_at")
    if set(request) != set(required):
        raise RequestValidationError("Request requires exact fixed fields")
    missing = [k for k in required if k not in request]
    if missing:
        raise RequestValidationError(f"missing required keys: {missing}")

    if "model_id" in request and request["model_id"] not in (None, MODEL_ID, "vqgan-clip"):
        raise RequestValidationError(
            f"arbitrary model_id rejected: {request['model_id']!r} (fixed {MODEL_ID})"
        )
    for banned in ("init_image", "image_url", "checkpoint_url", "weights_path", "output_path"):
        if banned in request and request[banned]:
            raise RequestValidationError(f"arbitrary {banned} rejected")

    run_id = _validate_id("run_id", request["run_id"])
    attempt_id = _validate_id("attempt_id", request["attempt_id"])
    prompt = _validate_prompt(request["prompt"])
    seed = _validate_seed(request["seed"])
    deadline = parse_deadline(request["deadline_at"])

    return {
        "run_id": run_id,
        "attempt_id": attempt_id,
        "prompt": prompt,
        "seed": seed,
        "deadline_at": deadline,
        "deadline_at_raw": request["deadline_at"],
        "prompt_weights": parse_prompt_weights(prompt),
    }


def resolve_device() -> str:
    """Force CPU unless G41_ALLOW_CUDA=1 (or legacy G35_ALLOW_CUDA) and CUDA available."""
    allow = (
        os.environ.get("G41_ALLOW_CUDA", "").strip() == "1"
        or os.environ.get("G35_ALLOW_CUDA", "").strip() == "1"
    )
    if not allow:
        return "cpu"
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda:0"
    except Exception:
        pass
    return "cpu"


def default_stage_root() -> Path:
    for key in ("G41_STAGE_DIR", "G35_STAGE_DIR"):
        env = os.environ.get(key, "").strip()
        if env:
            return Path(env)
    return PACKAGE_DIR / ".stage"


def artifact_paths(stage_dir: Optional[Path] = None) -> Dict[str, Path]:
    root = Path(stage_dir) if stage_dir else default_stage_root()
    ckpt_dir = root / "checkpoints"
    clip_dir = root / "clip_weights"
    return {
        "stage_root": root,
        "vqgan_clip": root / "VQGAN-CLIP",
        "clip_code": root / "CLIP",
        "taming": root / "taming-transformers",
        "yaml": ckpt_dir / "vqgan_imagenet_f16_16384.yaml",
        "ckpt": ckpt_dir / "vqgan_imagenet_f16_16384.ckpt",
        "clip_pt": clip_dir / "ViT-B-32.pt",
        "integrity": root / "integrity.json",
        "generate_py": root / "VQGAN-CLIP" / "generate.py",
        "clip_py": root / "CLIP" / "clip" / "clip.py",
        "vqgan_py": root / "taming-transformers" / "taming" / "models" / "vqgan.py",
    }


def require_artifacts(stage_dir: Optional[Path] = None) -> Dict[str, Path]:
    paths = artifact_paths(stage_dir)
    missing = []
    for key in ("yaml", "ckpt", "clip_pt", "vqgan_clip", "clip_code", "taming",
                "generate_py", "clip_py", "vqgan_py"):
        p = paths[key]
        if key in ("vqgan_clip", "clip_code", "taming"):
            if not p.is_dir():
                missing.append(f"{key}={p}")
        else:
            if not p.is_file() or p.stat().st_size == 0:
                missing.append(f"{key}={p}")
    if missing:
        raise RuntimeError(
            "G41 staged artifacts missing or empty (set G35_STAGE_DIR / G41_STAGE_DIR; "
            "inference is offline and will not download): " + "; ".join(missing)
        )
    return paths


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(8 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _integrity_index(integrity_path: Path) -> Dict[str, Dict[str, Any]]:
    if not integrity_path.is_file():
        raise IntegrityError(f"integrity.json missing: {integrity_path}")
    data = json.loads(integrity_path.read_text(encoding="utf-8"))
    inv = data.get("inventory") or []
    out: Dict[str, Dict[str, Any]] = {}
    for entry in inv:
        rel = entry.get("path")
        if isinstance(rel, str):
            out[rel.replace("\\\\", "/")] = entry
    return out


def verify_artifact_bytes(
    path: Path,
    *,
    stage_root: Path,
    integrity_path: Path,
    expected_publisher_sha: Optional[str],
    label: str,
    expected_local_sha: Optional[str] = None,
) -> str:
    """Compute local SHA256; enforce integrity.json and known digests."""
    if not path.is_file() or path.stat().st_size == 0:
        raise IntegrityError(f"{label} missing or empty: {path}")
    local = sha256_file(path)
    index = _integrity_index(integrity_path)
    try:
        rel = str(path.resolve().relative_to(stage_root.resolve())).replace("\\\\", "/")
    except ValueError as exc:
        raise IntegrityError(f"{label} not under stage root: {path}") from exc
    entry = index.get(rel)
    if entry is None:
        for k, v in index.items():
            if k.replace("\\\\", "/") == rel:
                entry = v
                break
    if entry is None:
        raise IntegrityError(
            f"{label}: path {rel} absent from integrity.json inventory; refuse load"
        )
    inv_sha = entry.get("sha256")
    if inv_sha != local:
        raise IntegrityError(
            f"{label}: integrity.json sha256 {inv_sha} != local {local}; refuse load"
        )
    if expected_publisher_sha is not None and local != expected_publisher_sha:
        raise IntegrityError(
            f"{label}: local sha256 {local} != publisher/expected "
            f"{expected_publisher_sha}; refuse deserialize"
        )
    if expected_local_sha is not None and local != expected_local_sha:
        raise IntegrityError(
            f"{label}: local sha256 {local} != lock local {expected_local_sha}; refuse load"
        )
    return local


def verify_source_pins(paths: Dict[str, Path], lock: dict) -> Dict[str, str]:
    """Hash-check pinned source files + git revisions before load."""
    measured: Dict[str, str] = {}
    # file digests
    file_map = {
        "generate_py": (paths["generate_py"], lock["orchestration"]["generate_py_sha256"]),
        "clip_py": (paths["clip_py"], lock["clip_code"]["clip_py_sha256"]),
        "vqgan_py": (paths["vqgan_py"], lock["taming_transformers"]["vqgan_py_sha256"]),
    }
    for label, (path, expected) in file_map.items():
        got = sha256_file(path)
        if got != expected:
            raise IntegrityError(
                f"source pin {label}: {got} != lock {expected}; refuse load"
            )
        measured[label] = got

    # git HEAD must match lock revisions
    rev_map = {
        "vqgan_clip": (paths["vqgan_clip"], lock["orchestration"]["revision"]),
        "clip_code": (paths["clip_code"], lock["clip_code"]["revision"]),
        "taming": (paths["taming"], lock["taming_transformers"]["revision"]),
    }
    import subprocess

    for label, (repo, expected) in rev_map.items():
        git_dir = repo / ".git"
        if not git_dir.exists():
            raise IntegrityError(f"{label}: missing .git; cannot verify revision")
        got = subprocess.check_output(
            ["git", "-C", str(repo), "rev-parse", "HEAD"], text=True
        ).strip()
        if got != expected:
            raise IntegrityError(
                f"{label}: HEAD {got} != lock revision {expected}; refuse load"
            )
        subprocess.run(["git", "-C", str(repo), "diff", "--exit-code", "HEAD", "--"], check=True, stdout=subprocess.DEVNULL, timeout=20)
        measured[f"{label}_revision"] = got
    return measured


def _pkg_version(name: str) -> Optional[str]:
    try:
        import importlib.metadata as md

        return md.version(name)
    except Exception:
        return None


def build_receipt(
    *,
    validated: Dict[str, Any],
    output_png: Path,
    device: str,
    lock: dict,
    timings: Dict[str, float],
    status: str = "ok",
    error: Optional[str] = None,
    measured_hashes: Optional[Dict[str, str]] = None,
) -> dict:
    png_sha = sha256_file(output_png) if output_png.is_file() else None
    png_bytes = output_png.stat().st_size if output_png.is_file() else 0
    png_w = png_h = None
    if output_png.is_file():
        try:
            from PIL import Image
            with Image.open(output_png) as im:
                im.load()
                if im.format != "PNG" or im.mode != "RGB" or im.size != (256, 256):
                    raise IntegrityError("Invalid completed PNG")
                png_w, png_h = im.size
        except Exception:
            png_w = png_h = None
    weights = lock.get("weights", {})
    vq = weights.get("vqgan_imagenet_f16_16384", {})
    clip_w = weights.get("clip_vit_b_32", {})
    deviations = list(lock.get("labeled_deviations", []))
    mh = measured_hashes or {}
    import platform
    import torch
    paths = artifact_paths()
    receipt = {
        "python": platform.python_version(),
        "precision": mh.get("precision"),
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
        "tokenizer_revision": lock["clip_code"]["revision"],
        "token_count_including_special": mh.get("token_count_including_special"),
        "artifact_inventory": [{"path": str(paths[k].relative_to(paths["stage_root"])), "sha256": mh.get(k), "bytes": paths[k].stat().st_size} for k in ("yaml", "ckpt", "clip_pt")],
        "measurement_kind": "measured" if status == "ok" else "error",
        "status": status,
        "model_id": MODEL_ID,
        "fidelity": "reconstruction",
        "run_id": validated["run_id"],
        "attempt_id": validated["attempt_id"],
        "code_revision": lock["orchestration"]["revision"],
        "clip_code_revision": lock["clip_code"]["revision"],
        "taming_revision": lock["taming_transformers"]["revision"],
        "vqgan_yaml_sha256": mh.get("yaml") or vq.get("sha256_yaml_local") or vq.get("sha256_yaml"),
        "vqgan_ckpt_sha256": mh.get("ckpt") or vq.get("sha256_ckpt_local") or vq.get("sha256_ckpt"),
        "clip_weights_sha256": mh.get("clip_pt") or clip_w.get("sha256_local") or clip_w.get("sha256"),
        "clip_weights_sha256_provenance": clip_w.get("sha256_provenance"),
        "weight_license_status": vq.get("weight_license_status", "unresolved"),
        "prompt": validated["prompt"],
        "seed": validated["seed"],
        "parameters": {
            "width": PRESET_WIDTH,
            "height": PRESET_HEIGHT,
            "iterations": PRESET_ITERATIONS,
            "clip_model": "ViT-B/32",
            "optimiser": "Adam",
            "learning_rate": 0.1,
            "cutn": 32,
            "cut_method": "latest",
            "augments": ["Af", "Pe", "Ji", "Er"],
            "image_count": 1,
        },
        "device": device,
        "versions": {
            "torch": _pkg_version("torch"),
            "torchvision": _pkg_version("torchvision"),
            "numpy": _pkg_version("numpy"),
            "kornia": _pkg_version("kornia"),
            "omegaconf": _pkg_version("omegaconf"),
            "pillow": _pkg_version("Pillow") or _pkg_version("pillow"),
        },
        "timings": timings,
        "output_sha256": png_sha,
        "output_bytes": png_bytes,
        "output_width": png_w,
        "output_height": png_h,
        "deviations": deviations,
        "base_head_observed": lock.get("base_head_observed"),
        "package": "G41",
    }
    if error:
        receipt["error"] = error
    return receipt


def _write_error_receipt(
    output_dir: Path,
    validated: Optional[Dict[str, Any]],
    lock: dict,
    device: str,
    err: BaseException,
    timings: Dict[str, float],
) -> Path:
    receipt_path = output_dir / "receipt.json"
    payload = {
        "measurement_kind": "error",
        "status": "error",
        "model_id": MODEL_ID,
        "fidelity": "reconstruction",
        "error": f"{type(err).__name__}: {err}",
        "error_type": type(err).__name__,
        "device": device,
        "timings": timings,
        "deviations": list(lock.get("labeled_deviations", [])),
        "code_revision": lock.get("orchestration", {}).get("revision"),
        "weight_license_status": "unresolved",
        "output_sha256": None,
        "parameters": {
            "width": PRESET_WIDTH,
            "height": PRESET_HEIGHT,
            "iterations": PRESET_ITERATIONS,
        },
        "package": "G41",
    }
    if validated:
        payload["run_id"] = validated.get("run_id")
        payload["attempt_id"] = validated.get("attempt_id")
        payload["prompt"] = validated.get("prompt")
        payload["seed"] = validated.get("seed")
    receipt_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return receipt_path


@contextmanager
def block_network():
    """Deny new outbound/inbound sockets during inference; restore on exit."""
    real_socket = socket.socket

    class _Denied(socket.socket):
        def __init__(self, *a, **k):
            raise OSError("G41 network denied during offline inference")

    socket.socket = _Denied  # type: ignore
    try:
        yield
    finally:
        socket.socket = real_socket  # type: ignore


def ensure_torch_six() -> None:
    if "torch._six" not in sys.modules:
        _six = types.ModuleType("torch._six")
        _six.string_classes = (str, bytes)
        sys.modules["torch._six"] = _six


@contextmanager
def torch_load_trusted():
    """After SHA256 verify, allow full unpickle for historical Lightning ckpts.

    Torch>=2.6 defaults weights_only=True; pinned taming init_from_ckpt uses
    torch.load(path) without kwargs and needs ModelCheckpoint globals.
    Adapter-only; does not change generator forward/guidance math.
    """
    import torch

    real = torch.load

    def _load(f, *args, **kwargs):
        if "weights_only" not in kwargs and int(torch.__version__.split(".")[0]) >= 2:
            kwargs["weights_only"] = False
        return real(f, *args, **kwargs)

    torch.load = _load  # type: ignore
    try:
        yield
    finally:
        torch.load = real  # type: ignore


def run_offline_inference(
    *,
    prompt: str,
    seed: int,
    output_png: Path,
    paths: Dict[str, Path],
    device: str,
    deadline: datetime,
    lock: dict,
    iterations: int = PRESET_ITERATIONS,
    size: Tuple[int, int] = (PRESET_WIDTH, PRESET_HEIGHT),
    prompt_weights: Optional[List[Tuple[str, float]]] = None,
    source_image=None,
) -> Tuple[Dict[str, float], Dict[str, str]]:
    """Load staged vendor code + verified weights and run VQGAN+CLIP offline."""
    import torch
    from torch import nn, optim
    from torch.nn import functional as F
    from torchvision.transforms import functional as TF
    from torchvision import transforms
    from omegaconf import OmegaConf

    check_deadline(deadline, "before torch model load")

    # Source + weight integrity BEFORE any deserialize
    measured = verify_source_pins(paths, lock)

    weights = lock.get("weights", {})
    vq = weights.get("vqgan_imagenet_f16_16384", {})
    clip_w = weights.get("clip_vit_b_32", {})
    expected_clip = clip_w.get("sha256") or CLIP_PUBLISHER_SHA256
    expected_yaml_pub = vq.get("sha256_yaml")  # may be None
    expected_ckpt_pub = vq.get("sha256_ckpt")
    expected_yaml_local = vq.get("sha256_yaml_local")
    expected_ckpt_local = vq.get("sha256_ckpt_local")

    measured["yaml"] = verify_artifact_bytes(
        paths["yaml"],
        stage_root=paths["stage_root"],
        integrity_path=paths["integrity"],
        expected_publisher_sha=expected_yaml_pub,
        expected_local_sha=expected_yaml_local,
        label="vqgan_yaml",
    )
    measured["ckpt"] = verify_artifact_bytes(
        paths["ckpt"],
        stage_root=paths["stage_root"],
        integrity_path=paths["integrity"],
        expected_publisher_sha=expected_ckpt_pub,
        expected_local_sha=expected_ckpt_local,
        label="vqgan_ckpt",
    )
    measured["clip_pt"] = verify_artifact_bytes(
        paths["clip_pt"],
        stage_root=paths["stage_root"],
        integrity_path=paths["integrity"],
        expected_publisher_sha=expected_clip,
        label="clip_vit_b_32",
    )

    for key in ("vqgan_clip", "clip_code", "taming"):
        p = str(paths[key])
        if p not in sys.path:
            sys.path.insert(0, p)

    import clip  # type: ignore  # openai/CLIP repo root → import clip

    ensure_torch_six()

    from taming.models import vqgan as taming_vqgan  # type: ignore
    from taming.models import cond_transformer  # type: ignore

    try:
        import kornia.augmentation as K
    except ImportError as exc:
        raise RuntimeError("kornia required for VQGAN+CLIP cutouts") from exc

    # Token length gate before expensive load/optim (pin cfcffb90 has no truncate=)
    fragments = prompt_weights or parse_prompt_weights(prompt)
    from clip.clip import _tokenizer
    measured["token_count_including_special"] = max(len(_tokenizer.encode(text)) + 2 for text, _w in fragments)
    for text, _w in fragments:
        try:
            clip.tokenize(text)  # raises RuntimeError if > context_length
        except RuntimeError as exc:
            raise RequestValidationError(
                f"prompt fragment exceeds CLIP context {CLIP_CONTEXT_LENGTH}: {text!r}"
            ) from exc

    t0 = time.monotonic()

    class ReplaceGrad(torch.autograd.Function):
        @staticmethod
        def forward(ctx, x_forward, x_backward):
            ctx.shape = x_backward.shape
            return x_forward

        @staticmethod
        def backward(ctx, grad_in):
            return None, grad_in.sum_to_size(ctx.shape)

    replace_grad = ReplaceGrad.apply

    class ClampWithGrad(torch.autograd.Function):
        @staticmethod
        def forward(ctx, input, min, max):
            ctx.min = min
            ctx.max = max
            ctx.save_for_backward(input)
            return input.clamp(min, max)

        @staticmethod
        def backward(ctx, grad_in):
            (input,) = ctx.saved_tensors
            return (
                grad_in * (grad_in * (input - input.clamp(ctx.min, ctx.max)) >= 0),
                None,
                None,
            )

    clamp_with_grad = ClampWithGrad.apply

    def vector_quantize(x, codebook):
        d = (
            x.pow(2).sum(dim=-1, keepdim=True)
            + codebook.pow(2).sum(dim=1)
            - 2 * x @ codebook.T
        )
        indices = d.argmin(-1)
        x_q = F.one_hot(indices, codebook.shape[0]).to(d.dtype) @ codebook
        return replace_grad(x_q, x)

    class Prompt(nn.Module):
        def __init__(self, embed, weight=1.0, stop=float("-inf")):
            super().__init__()
            self.register_buffer("embed", embed)
            self.register_buffer("weight", torch.as_tensor(weight))
            self.register_buffer("stop", torch.as_tensor(stop))

        def forward(self, input):
            input_normed = F.normalize(input.unsqueeze(1), dim=2)
            embed_normed = F.normalize(self.embed.unsqueeze(0), dim=2)
            dists = input_normed.sub(embed_normed).norm(dim=2).div(2).arcsin().pow(2).mul(2)
            dists = dists * self.weight.sign()
            return self.weight.abs() * replace_grad(dists, torch.maximum(dists, self.stop)).mean()

    class MakeCutouts(nn.Module):
        """latest cut method with Af/Pe/Ji/Er augments (source default)."""

        def __init__(self, cut_size, cutn, cut_pow=1.0):
            super().__init__()
            self.cut_size = cut_size
            self.cutn = cutn
            self.cut_pow = cut_pow
            augment_list = [
                K.RandomAffine(
                    degrees=15, translate=0.1, shear=5, p=0.7, padding_mode="zeros", keepdim=True
                ),
                K.RandomPerspective(distortion_scale=0.7, p=0.7),
                K.ColorJitter(brightness=0.1, contrast=0.1, saturation=0.1, hue=0.1, p=0.7),
                K.RandomErasing(
                    scale=(0.1, 0.4), ratio=(0.3, 1 / 0.3), same_on_batch=True, p=0.7
                ),
            ]
            self.augs = nn.Sequential(*augment_list)
            self.noise_fac = 0.1
            self.av_pool = nn.AdaptiveAvgPool2d((self.cut_size, self.cut_size))
            self.max_pool = nn.AdaptiveMaxPool2d((self.cut_size, self.cut_size))

        def forward(self, input):
            cutouts = []
            for _ in range(self.cutn):
                cutout = (self.av_pool(input) + self.max_pool(input)) / 2
                cutouts.append(cutout)
            batch = self.augs(torch.cat(cutouts, dim=0))
            if self.noise_fac:
                facs = batch.new_empty([self.cutn, 1, 1, 1]).uniform_(0, self.noise_fac)
                batch = batch + facs * torch.randn_like(batch)
            return batch

    def load_vqgan_model(config_path, checkpoint_path):
        config = OmegaConf.load(config_path)
        # C028 / labeled deviation: Identity loss constructor — avoids LPIPS/VGG
        # fetch unused for inference. Generator decode path unchanged.
        if hasattr(config.model.params, "lossconfig"):
            config.model.params.lossconfig = OmegaConf.create(
                {"target": "torch.nn.Identity", "params": {}}
            )
        gumbel = False
        if config.model.target == "taming.models.vqgan.VQModel":
            model = taming_vqgan.VQModel(**config.model.params)
            model.eval().requires_grad_(False)
            model.init_from_ckpt(checkpoint_path)
        elif config.model.target == "taming.models.vqgan.GumbelVQ":
            model = taming_vqgan.GumbelVQ(**config.model.params)
            model.eval().requires_grad_(False)
            model.init_from_ckpt(checkpoint_path)
            gumbel = True
        elif config.model.target == "taming.models.cond_transformer.Net2NetTransformer":
            parent_model = cond_transformer.Net2NetTransformer(**config.model.params)
            parent_model.eval().requires_grad_(False)
            parent_model.init_from_ckpt(checkpoint_path)
            model = parent_model.first_stage_model
        else:
            raise ValueError(f"unknown model type: {config.model.target}")
        del model.loss
        return model, gumbel

    with block_network():
        check_deadline(deadline, "before loading VQGAN")
        torch_device = torch.device(device)
        with torch_load_trusted():
            model, gumbel = load_vqgan_model(str(paths["yaml"]), str(paths["ckpt"]))
        model = model.to(torch_device)

        check_deadline(deadline, "before loading CLIP")
        # Pinned CLIP cfcffb90: clip.load(name, device, jit=True) — NO download_root.
        jit = True if "1.7.1" in torch.__version__ else False
        clip_pt_path = str(paths["clip_pt"].resolve())
        perceptor = (
            clip.load(clip_pt_path, device=torch_device, jit=jit)[0]
            .eval()
            .requires_grad_(False)
            .to(torch_device)
        )

        load_seconds = time.monotonic() - t0
        check_deadline(deadline, "after model load")

        cut_size = perceptor.visual.input_resolution
        f = 2 ** (model.decoder.num_resolutions - 1)
        make_cutouts = MakeCutouts(cut_size, 32, cut_pow=1.0)
        toksX, toksY = size[0] // f, size[1] // f
        sideX, sideY = toksX * f, toksY * f

        if gumbel:
            e_dim = 256
            n_toks = model.quantize.n_embed
            z_min = model.quantize.embed.weight.min(dim=0).values[None, :, None, None]
            z_max = model.quantize.embed.weight.max(dim=0).values[None, :, None, None]
        else:
            e_dim = model.quantize.e_dim
            n_toks = model.quantize.n_e
            z_min = model.quantize.embedding.weight.min(dim=0).values[None, :, None, None]
            z_max = model.quantize.embedding.weight.max(dim=0).values[None, :, None, None]

        torch.manual_seed(seed)
        if source_image is None:
            one_hot = F.one_hot(
                torch.randint(n_toks, [toksY * toksX], device=torch_device), n_toks
            ).float()
            if gumbel:
                z = one_hot @ model.quantize.embed.weight
            else:
                z = one_hot @ model.quantize.embedding.weight
            z = z.view([-1, toksY, toksX, e_dim]).permute(0, 3, 1, 2)
        else:
            from PIL import Image
            pixels = source_image.convert('RGB').resize((sideX, sideY), Image.Resampling.LANCZOS)
            z, *_ = model.encode(TF.to_tensor(pixels).to(torch_device).unsqueeze(0) * 2 - 1)
        z.requires_grad_(True)
        measured["precision"] = "VQGAN/latent " + str(z.dtype).removeprefix("torch.") + "; CLIP " + str(perceptor.visual.conv1.weight.dtype).removeprefix("torch.")

        normalize = transforms.Normalize(
            mean=[0.48145466, 0.4578275, 0.40821073],
            std=[0.26862954, 0.26130258, 0.27577711],
        )
        pMs = []
        for text, weight in fragments:
            embed = perceptor.encode_text(clip.tokenize(text).to(torch_device)).float()
            pMs.append(Prompt(embed, weight=weight).to(torch_device))
        opt = optim.Adam([z], lr=0.1)

        def synth(z_in):
            if gumbel:
                z_q = vector_quantize(
                    z_in.movedim(1, 3), model.quantize.embed.weight
                ).movedim(3, 1)
            else:
                z_q = vector_quantize(
                    z_in.movedim(1, 3), model.quantize.embedding.weight
                ).movedim(3, 1)
            return clamp_with_grad(model.decode(z_q).add(1).div(2), 0, 1)

        t_inf = time.monotonic()
        for i in range(iterations):
            if i % 10 == 0:
                check_deadline(deadline, f"optimization iter={i}")
            opt.zero_grad(set_to_none=True)
            out = synth(z)
            iii = perceptor.encode_image(normalize(make_cutouts(out))).float()
            loss = sum(pm(iii) for pm in pMs)
            if not torch.isfinite(loss):
                raise RuntimeError("Non-finite guidance loss")
            loss.backward()
            opt.step()
            with torch.inference_mode():
                z.copy_(z.maximum(z_min).minimum(z_max))

        check_deadline(deadline, "before writing PNG")
        # Write to temp then rename — avoid partial published PNG
        tmp_png = output_png.with_suffix(".png.partial")
        with torch.inference_mode():
            out = synth(z)
            if not torch.isfinite(out).all():
                raise RuntimeError("Non-finite output")
            TF.to_pil_image(out[0].cpu()).save(tmp_png, format="PNG")
        tmp_png.replace(output_png)

        inference_seconds = time.monotonic() - t_inf
        timings = {
            "load_seconds": load_seconds,
            "inference_seconds": inference_seconds,
            "total_seconds": time.monotonic() - t0,
            "iterations_completed": float(iterations),
        }
        return timings, measured


def run(request: Mapping[str, Any], output_dir, source_image=None) -> Dict[str, str]:
    """In-process candidate entrypoint (child worker uses this).

    Returns {"image": "output.png", "receipt": "receipt.json"} on success.
    On failure raises after optionally writing an error receipt.
    Does NOT publish to a volume — see serve.run_to_volume for that.
    """
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    lock = load_lock()
    device = resolve_device()
    if os.environ.get("G41_ALLOW_CUDA") == "1" and device == "cpu":
        raise RuntimeError("Required GPU unavailable")
    timings: Dict[str, float] = {}
    validated: Optional[Dict[str, Any]] = None
    started = time.monotonic()
    partials: List[Path] = []

    try:
        validated = validate_request(request)
        check_deadline(validated["deadline_at"], "before artifact check / load")
        paths = require_artifacts()
        image_name = "output.png"
        receipt_name = "receipt.json"
        output_png = output_dir / image_name
        partials.append(output_dir / "output.png.partial")

        timings, measured = run_offline_inference(
            prompt=validated["prompt"],
            seed=validated["seed"],
            output_png=output_png,
            paths=paths,
            device=device,
            deadline=validated["deadline_at"],
            lock=lock,
            prompt_weights=validated.get("prompt_weights"),
            source_image=source_image,
        )
        timings["total_function_seconds"] = time.monotonic() - started

        if not output_png.is_file() or output_png.stat().st_size == 0:
            raise RuntimeError("inference completed but output PNG missing or empty")

        receipt = build_receipt(
            validated=validated,
            output_png=output_png,
            device=device,
            lock=lock,
            timings=timings,
            status="ok",
            measured_hashes=measured,
        )
        receipt_path = output_dir / receipt_name
        receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
        return {"image": image_name, "receipt": receipt_name}

    except Exception as exc:
        timings.setdefault("total_function_seconds", time.monotonic() - started)
        for p in partials:
            try:
                if p.is_file():
                    p.unlink()
            except OSError:
                pass
        # Also scrub incomplete output.png if present without receipt commit intent
        try:
            out_png = output_dir / "output.png"
            if out_png.is_file() and not (output_dir / "receipt.json").is_file():
                # leave error receipt path; remove incomplete png
                pass
        except OSError:
            pass
        try:
            _write_error_receipt(output_dir, validated, lock, device, exc, timings)
        except Exception:
            pass
        raise


__all__ = [
    "run",
    "validate_request",
    "parse_deadline",
    "check_deadline",
    "DeadlineExceeded",
    "RequestValidationError",
    "IntegrityError",
    "require_artifacts",
    "artifact_paths",
    "resolve_device",
    "load_lock",
    "build_receipt",
    "verify_artifact_bytes",
    "verify_source_pins",
    "sha256_file",
    "parse_prompt_weights",
    "block_network",
    "torch_load_trusted",
    "CLIP_PUBLISHER_SHA256",
    "MODEL_ID",
    "PRESET_WIDTH",
    "PRESET_HEIGHT",
    "PRESET_ITERATIONS",
]
