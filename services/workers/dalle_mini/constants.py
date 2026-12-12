"""Pinned identities and official sampling defaults for DALL·E Mini (not Mega).

G42 Mini Linux readiness (from G39). Artifact pins match G37 (HF LFS exact sizes/hashes).
Production model_id allowlist excludes fixture identities (C028/QA).
"""

from __future__ import annotations

from pathlib import Path

PACKET = "G42"
G37_PACKET = "G37"

# Provenance pins — HF API tree @ revision (immutable). Same as G37.
MINI_REPO_ID = "dalle-mini/dalle-mini"
MINI_REVISION = "b379105618f722c8b215efb98c6b0b58e2cf9ea2"
MINI_WEIGHT_FILE = "flax_model.msgpack"
MINI_WEIGHT_PUBLISHED_SHA256 = (
    "df70127fbf804aaec7b9eeb54bc123283405ea74e5047bede4986638a384951a"
)
MINI_WEIGHT_PUBLISHED_SIZE = 1_751_336_743
MINI_WEIGHT_GIT_OID = "1f56208bf9d81e239fb3516df446bb18d1fded8f"

VQGAN_REPO_ID = "dalle-mini/vqgan_imagenet_f16_16384"
VQGAN_REVISION = "9f990ec03ea054204706013e2176bbb498ebc387"
VQGAN_WEIGHT_FILE = "flax_model.msgpack"
VQGAN_WEIGHT_PUBLISHED_SHA256 = (
    "5ef1a8f63877e450b2616169dcd1ab8f7b8a5eb95160549a1805e9e4511caa93"
)
VQGAN_WEIGHT_PUBLISHED_SIZE = 304_306_804
VQGAN_WEIGHT_GIT_OID = "09fd60e74eeb88be6981fd6c888e7807cfd60fd5"
VQGAN_LICENSE = "UNKNOWN"  # G01: HF port empty license; Heidelberg unresolved

# Pinned decoder code (vqgan-jax) — G37 QA recovered from direct_url.json
VQGAN_JAX_GIT = "https://github.com/patil-suraj/vqgan-jax.git"
VQGAN_JAX_COMMIT = "10ef240f8ace869e437f3c32d14898f61512db12"

CODE_REPO = "https://github.com/borisdayma/dalle-mini"
CODE_LICENSE = "Apache-2.0"
DALLE_MINI_PIP = "dalle-mini==0.1.1"

# Production identity allowlist only (C028). fixture-dalle-mini is NOT production.
PRODUCTION_MODEL_IDS = frozenset(
    {
        "dalle-mini",
        "dalle-mini/dalle-mini",
    }
)
# Test-only identity (never accepted by run_to_volume / production validate).
TEST_MODEL_IDS = frozenset({"fixture-dalle-mini"})
ALLOWED_MODEL_IDS = PRODUCTION_MODEL_IDS | TEST_MODEL_IDS

# Official inference notebook defaults
# Source: https://github.com/borisdayma/dalle-mini/blob/main/tools/inference/inference_pipeline.ipynb
SAMPLING_DEFAULTS = {
    "top_k": None,  # gen_top_k
    "top_p": None,  # gen_top_p
    "temperature": None,
    "condition_scale": 10.0,  # cond_scale
    "output_width": 256,
    "output_height": 256,
    "do_sample": True,
    "num_beams": 1,
}

ALLOWED_IMAGE_COUNTS = frozenset({1, 4})

# contracts/common.schema.json Id
ID_PATTERN = r"^[a-z0-9][a-z0-9._-]{0,95}$"
SEED_MIN = 0
SEED_MAX = 4_294_967_295
PROMPT_MAX_CODEPOINTS = 500

ALLOWED_REQUEST_KEYS = frozenset(
    {
        "run_id",
        "attempt_id",
        "prompt",
        "seed",
        "deadline_at",
        "image_count",
        "model_id",
    }
)

# Serving transport currently reads one PNG named image.png (shared path).
TRANSPORT_SINGLE_PNG_NAME = "image.png"
# Candidate four-output labels (require multi-output contract change to publish).
GRID_LABELS_FOUR = ("image_00", "image_01", "image_02", "image_03")

# Explicit GPU platforms for serving (no CPU fallback on serving path).
SERVING_JAX_PLATFORMS = frozenset({"cuda", "gpu"})
DEFAULT_SERVING_JAX_PLATFORM = "cuda"

# Credential-free child env allowlist (model after stylegan/laion400m).
CHILD_ENV_ALLOWLIST = (
    "PATH",
    "LD_LIBRARY_PATH",
    "CUDA_VISIBLE_DEVICES",
    "NVIDIA_VISIBLE_DEVICES",
    "NVIDIA_DRIVER_CAPABILITIES",
    "CUDA_HOME",
    "CUDA_PATH",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
)

# Forced offline / isolation keys always set in child (values controlled by parent).
CHILD_ENV_FORCED = {
    "PYTHONNOUSERSITE": "1",
    "PYTHONDONTWRITEBYTECODE": "1",
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "TOKENIZERS_PARALLELISM": "false",
    "OMP_NUM_THREADS": "1",
}

# Default relative path to G37 staged artifacts (explicit local reference; do not copy).
DEFAULT_G37_STAGE = Path(__file__).resolve().parent.parent / "G37" / ".stage"

# Publication margin reserved before absolute deadline (seconds).
PUBLICATION_MARGIN_SECONDS = 2.0

# PNG bounds
PNG_MAX_BYTES = 6 * 1024 * 1024
EXPECTED_WIDTH = 256
EXPECTED_HEIGHT = 256

# Framework pins (CPU-validated in G37; CUDA image separate).
FRAMEWORK_PINS = {
    "jax": "0.4.30",
    "jaxlib": "0.4.30",
    "jax-cuda12-plugin": "0.4.30",
    "jax-cuda12-pjrt": "0.4.30",
    "flax": "0.8.5",
    "transformers": "4.25.1",
    "numpy": "1.26.4",  # G37 observed; keep pinned vs resolver float
    "Pillow": "9.5.0",
    "dalle-mini": "0.1.1",
    "vqgan-jax": VQGAN_JAX_COMMIT,
}

# Official jax 0.4.30 extras (PyPI requires_dist): cuda12 ->
# jaxlib==0.4.30 + jax-cuda12-plugin[with_cuda]==0.4.30 (pulls jax-cuda12-pjrt).
# Linux cp311 manylinux2014_x86_64 wheel hashes observed via pip download:
CUDA_JAX_WHEEL_SHA256 = {
    "jaxlib-0.4.30-cp311-cp311-manylinux2014_x86_64.whl":
        "16b2ab18ea90d2e15941bcf45de37afc2f289a029129c88c8d7aba0404dd0043",
    "jax_cuda12_plugin-0.4.30-cp311-cp311-manylinux2014_x86_64.whl":
        "a51c753b3064d8de6e769199ac44d26ce8bb616acef92b2b580d1d082ed833e8",
    "jax_cuda12_pjrt-0.4.30-py3-none-manylinux2014_x86_64.whl":
        "895d0198ad99638fcaf976c47592e2a543eef79ea15fabd24a402d055390c328",
}

# Docker Hub tag metadata for nvidia/cuda:12.2.2-cudnn8-runtime-ubuntu22.04
BASE_IMAGE_REF = "nvidia/cuda:12.2.2-cudnn8-runtime-ubuntu22.04"
BASE_IMAGE_DIGEST_MANIFEST_LIST = (
    "sha256:2d913b09e6be8387e1a10976933642c73c840c0b735f0bf3c28d97fc9bc422e0"
)
BASE_IMAGE_DIGEST_AMD64 = (
    "sha256:131e238d724ee145317f10d6c8eba0d301439c6c8764b02473510e7035756e81"
)
BASE_IMAGE_LOCKED = f"{BASE_IMAGE_REF}@{BASE_IMAGE_DIGEST_MANIFEST_LIST}"

WORKING_TREE_BASE_AT_CLAIM = "88784f01c6c2cbeef53058f7b903df0aa1f111dc"
CONTRACT_DIGEST_CLAIMED = (
    "7008bba89b2e05cf1d2c8b21257df39052f9945260a256bc56de5926cd01f3a7"
)
CONTRACT_VERSION = "0.1.0"

ARTIFACT_VOLUME_NAME = "oldmodels-dalle-mini-artifacts"
RESULT_VOLUME_NAME = "oldmodels-dalle-mini-results"
RESULT_MOUNT_PATH = "/results"
ARTIFACT_MOUNT_PATH = "/opt/models/dalle-mini"

# Optional immutable profile is baked into the separate Mega image, never supplied
# by a request or an environment variable. Mini remains the default image.
import json as _json
_profile_path = Path(__file__).with_name('model-profile.json')
MODEL_ID = 'dalle-mini'
PRESET_ID = 'mini-256-cfg10-v1'
if _profile_path.is_file():
    _profile = _json.loads(_profile_path.read_text())
    if _profile['model_id'] != 'dalle-mega':
        raise ValueError('Unknown baked model profile')
    MODEL_ID = _profile['model_id']
    PRESET_ID = _profile['preset_id']
    MINI_REPO_ID = _profile['repo_id']
    MINI_REVISION = _profile['revision']
    MINI_WEIGHT_PUBLISHED_SHA256 = _profile['weight_sha256']
    MINI_WEIGHT_PUBLISHED_SIZE = _profile['weight_bytes']
    PRODUCTION_MODEL_IDS = frozenset({MODEL_ID, MINI_REPO_ID})
    ALLOWED_MODEL_IDS = PRODUCTION_MODEL_IDS | TEST_MODEL_IDS
