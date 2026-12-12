"""Model identity and defaults come from the Node catalog. This module adds
only execution limits, host profiles and native model-specific checks."""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
from typing import Any, Callable

MAX_DEADLINE_SECONDS = 450
DEFAULT_PROFILE = "modal-t4"
CATALOG = json.loads(Path(__file__).with_name("catalog.json").read_text())
if CATALOG.get("version") != 1:
    raise ValueError("Unsupported worker catalog")
MODELS = CATALOG["models"]

# Different hardware requires a distinct declared runtime identity.
EXPERIMENTAL = frozenset(("laion400m", "disco-diffusion", "sdxl", "dalle-mega"))


def experimental_models():
    selected = {m.strip() for m in os.environ.get("OLD_MODELS_EXPERIMENTAL_GPU_MODELS", "").split(",") if m.strip()}
    if not selected <= EXPERIMENTAL:
        raise ValueError("Unknown experimental GPU model")
    return selected


AMPERE = {
    "sd-1-4": "sd14-compvis-plms-ampere-v1",
    "stylegan": "stylegan-tf115-ampere-v3",
    "vqgan-clip": "vqgan-clip-torch111-ampere-v1",
    "dalle-mini": "dalle-mini-jax0430-ampere-fp32-v1",
}


@dataclass(frozen=True)
class ModelSpec:
    model_id: str
    template: str
    deadline_seconds: int
    validates_prompt: bool = False
    fixed_source_ids: tuple[str, ...] = ()

    @property
    def accession_id(self) -> str:
        return MODELS[self.model_id]["accession_id"]

    @property
    def presets(self):
        return MODELS[self.model_id]["presets"]

    def runtime_for(self, profile: str) -> str:
        if profile not in ("modal-t4", "kubernetes-ampere"):
            raise KeyError("Unsupported profile")
        if profile == "kubernetes-ampere" and self.model_id in experimental_models():
            return self.model_id + "-local-gpu-v1"
        if profile == "kubernetes-ampere" and self.model_id in AMPERE:
            return AMPERE[self.model_id]
        return MODELS[self.model_id]["runtime_id"]


SPECS = {spec.model_id: spec for spec in (
    ModelSpec("sd-1-4", "sd14", 420, True),
    ModelSpec("vqgan-clip", "vqgan", 300, True),
    ModelSpec("dalle-mini", "mini", 300, True),
    ModelSpec("dalle-mega", "mega", 300, True),
    ModelSpec("disco-diffusion", "disco", 300, True),
    ModelSpec("controlnet", "controlnet", 420, True),
    ModelSpec("laion400m", "laion400m", 300, True),
    ModelSpec("sdxl", "sdxl", 420, True),
    ModelSpec("ganbreeder", "ganbreeder", 180),
    ModelSpec("aligndraw", "museum", 180),
    ModelSpec("attngan-coco", "museum", 180),
    ModelSpec("dcgan", "cpu-torch310", 120),
    ModelSpec("biggan", "cpu-torch311", 180),
    ModelSpec("draw", "numpy-cpu", 120),
    ModelSpec("original-vae", "numpy-cpu", 120),
    ModelSpec("efros-leung", "numpy-cpu", 150),
    ModelSpec("image-quilting", "numpy-cpu", 150),
    ModelSpec("stylegan", "stylegan", 180),
    ModelSpec("pix2pix", "cpu-torch310", 120, fixed_source_ids=("pix2pix-facades-testb-1",)),
    ModelSpec("deepdream", "deepdream", 300, fixed_source_ids=("deepdream-src-sky-01", "deepdream-src-foliage-01")),
)}
if set(MODELS) != set(SPECS):
    raise ValueError("Catalog and workers disagree")


def expected_parameters(spec, preset_id, supplied):
    if not isinstance(supplied, dict):
        return None
    expected = dict(spec.presets[preset_id]["parameters"])
    model = spec.model_id
    if expected.get("image_mode") == "init":
        if "denoising_strength" in expected:
            strength = supplied.get("denoising_strength")
            if type(strength) not in (float, int) or not .3 <= strength <= .9:
                return None
            expected["denoising_strength"] = strength
            if model == "disco-diffusion":
                expected["skip_steps"] = 50 - math.floor(50 * strength + .5)
        return expected
    if model == "ganbreeder":
        from services.workers.ganbreeder.controls import validate_parameters
        validate_parameters(supplied)
        return dict(supplied)
    if model == "controlnet":
        from services.workers.controlnet.runtime import validate_parameters
        checked = validate_parameters(supplied)
        if checked.get("control_mode", "canny") != expected.get("control_mode", "canny"):
            return None
        return checked
    if model == "biggan":
        return _biggan_parameters(supplied)
    if model == "deepdream" and set(supplied) == set(expected):
        return _deepdream_parameters(supplied)
    if model == "stylegan" and set(supplied) == set(expected):
        if supplied.get("domain") != expected.get("domain"):
            return None
        return _stylegan_parameters(supplied)
    return expected


def _biggan_parameters(parameters: Any) -> dict[str, Any] | None:
    """BigGAN's parameter set has three permitted shapes and caller-chosen
    class/truncation values, so the expectation is derived from the request and
    then compared with the same type-strict rule as any fixed set."""
    import math
    allowed = (
        {"model_id", "width", "height", "image_count", "class_id", "truncation"},
        {"model_id", "width", "height", "image_count", "class_id", "truncation",
         "secondary_class_id", "class_mix"},
        {"model_id", "width", "height", "image_count", "class_id", "truncation",
         "secondary_class_id", "class_mix", "tertiary_class_id", "tertiary_class_mix"},
    )
    if not isinstance(parameters, dict) or set(parameters) not in allowed:
        return None
    class_id, truncation = parameters.get("class_id"), parameters.get("truncation")
    if type(class_id) is not int or not 0 <= class_id <= 999:
        return None
    if type(truncation) not in (int, float) or not math.isfinite(truncation) or not 0.1 <= truncation <= 1:
        return None
    expected = {"model_id": "biggan", "width": 512, "height": 512, "image_count": 1,
                "class_id": class_id, "truncation": truncation}
    if "secondary_class_id" in parameters:
        secondary, mix = parameters.get("secondary_class_id"), parameters.get("class_mix")
        if type(secondary) is not int or not 0 <= secondary <= 999:
            return None
        if type(mix) not in (int, float) or not math.isfinite(mix) or not 0 <= mix <= 1:
            return None
        expected.update(secondary_class_id=secondary, class_mix=mix)
    if "tertiary_class_id" in parameters:
        tertiary, tmix = parameters.get("tertiary_class_id"), parameters.get("tertiary_class_mix")
        if type(tertiary) is not int or not 0 <= tertiary <= 999:
            return None
        if type(tmix) not in (int, float) or not math.isfinite(tmix) or not 0 <= tmix <= 1:
            return None
        expected.update(tertiary_class_id=tertiary, tertiary_class_mix=tmix)
    return expected


def _deepdream_networks() -> dict[str, Any]:
    """The published network manifest, which is also what the frontend offers.

    Read rather than duplicated: layer names, per-network size support and
    iteration ceilings all live in public/sources/deepdream/networks.json, and a
    second copy here would drift from the menu the visitor is shown.
    """
    relative = Path("public/sources/deepdream/networks.json")
    override = os.environ.get("OLD_MODELS_DEEPDREAM_NETWORKS_FILE")
    # The file sits at the repo root in a checkout and beside the service in the
    # container, which are different depths, so walk up rather than assume one.
    candidates = ([Path(override)] if override
                  else [parent / relative for parent in Path(__file__).resolve().parents])
    for candidate in candidates:
        if candidate.is_file():
            manifest = json.loads(candidate.read_text())
            return {network["network_id"]: network for network in manifest["networks"]}
    raise FileNotFoundError(f"DeepDream network manifest not found as {relative} above {__file__}")


# Docker installs the full set. A cluster may restrict the staged networks.
def _staged_networks() -> tuple[str, ...]:
    default = ",".join(_deepdream_networks()) if os.environ.get("OLD_MODELS_JOB_DRIVER") == "docker" else "bvlc-googlenet"
    raw = os.environ.get("OLD_MODELS_DEEPDREAM_NETWORKS", default)
    staged = tuple(name.strip() for name in raw.split(",") if name.strip())
    unknown = set(staged) - set(_deepdream_networks())
    if unknown:
        raise KeyError(f"Unknown DeepDream networks: {sorted(unknown)}")
    return staged


#: services/http/deepdream-admission.mjs:38 and networks.json default_parameters.
_DEEPDREAM_LEGACY = MODELS["deepdream"]["presets"]["deepdream-l2-4x10"]["parameters"]
_DEEPDREAM_CONTROLS_KEYS = {"model_id", "width", "height", "image_count", "network_id",
                            "iterations_per_octave", "octaves", "octave_scale", "step_size",
                            "jitter", "end_layer"}


def _deepdream_parameters(parameters: Any) -> dict[str, Any] | None:
    """One callable for both presets, told apart by their key sets.

    The original preset is a fixed profile. The controls preset lets the caller
    choose a network, a layer to amplify, a resolution and the dream's strength,
    so the expectation is derived from the request and then compared with the
    same type-strict rule as any fixed set. Mirrors the checks in
    deepdream-admission.mjs:52-62, and adds the staged-network restriction,
    which is a property of this image rather than of the model.
    """
    import math
    if not isinstance(parameters, dict):
        return None
    if set(parameters) == set(_DEEPDREAM_LEGACY):
        return dict(_DEEPDREAM_LEGACY)
    if set(parameters) != _DEEPDREAM_CONTROLS_KEYS:
        return None
    networks = _deepdream_networks()
    network = networks.get(parameters.get("network_id"))
    if network is None or parameters["network_id"] not in _staged_networks():
        return None
    width = parameters.get("width")
    if width not in network.get("supported_sizes", [512, 1024]) or parameters.get("height") != width:
        return None
    if parameters.get("end_layer") not in network["layers"]:
        return None
    iterations, octaves = parameters.get("iterations_per_octave"), parameters.get("octaves")
    if type(iterations) is not int or not 1 <= iterations <= network.get("max_iterations", 20):
        return None
    if type(octaves) is not int or not 1 <= octaves <= network.get("max_octaves", 4):
        return None
    numbers = {}
    for key, low, high in (("octave_scale", 1.0, 2.0), ("step_size", 0.1, 5.0), ("jitter", 0, 64)):
        value = parameters.get(key)
        if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
            return None
        numbers[key] = value
    return {"model_id": "deepdream", "width": width, "height": width, "image_count": 1,
            "network_id": parameters["network_id"], "iterations_per_octave": iterations,
            "octaves": octaves, "end_layer": parameters["end_layer"], **numbers}


#: services/http/pix2pix-admission.mjs. The facade preset translates a building
#: layout and accepts the built-in label image; the three edge presets translate
#: an outline drawing and require one.
_STYLEGAN_GEOMETRY = {"cats": (256, 256), "bedrooms": (256, 256), "cars": (512, 384)}
_STYLEGAN_MIX_SCALES = ("coarse", "middle", "fine")
_STYLEGAN_MODES = ("single", "mix", "blend")


def _stylegan_parameters(parameters: Any) -> dict[str, Any] | None:
    """Four control presets plus one fixed profile, told apart by their keys.

    The style controls are caller-chosen, so the expectation is derived from the
    request and then compared with the same type-strict rule as any fixed set.
    Mirrors controls.py:24-38 and domain_controls.py, which the worker applies
    again on its own side.
    """
    import math
    if not isinstance(parameters, dict):
        return None
    fixed = {"model_id": "stylegan", "width": 1024, "height": 1024, "image_count": 1,
             "truncation_psi": 0.7, "truncation_cutoff": 8, "randomize_noise": False}
    if set(parameters) == set(fixed):
        return dict(fixed)
    controls = set(fixed) | {"mode", "secondary_seed", "mix_scale", "blend_amount", "noise_seed"}
    keys = set(parameters)
    # The three LSUN presets carry a domain; FFHQ does not. The preset id is not
    # passed to this callable, so the geometry is checked against whichever the
    # request names rather than assumed.
    if keys == controls:
        if (parameters.get("width"), parameters.get("height")) != (1024, 1024):
            return None
    elif keys == controls | {"domain"}:
        if _STYLEGAN_GEOMETRY.get(parameters.get("domain")) != (parameters.get("width"), parameters.get("height")):
            return None
    else:
        return None
    if parameters.get("mode") not in _STYLEGAN_MODES or parameters.get("mix_scale") not in _STYLEGAN_MIX_SCALES:
        return None
    if parameters.get("image_count") != 1 or parameters.get("truncation_cutoff") != 8:
        return None
    if parameters.get("randomize_noise") is not False or parameters.get("model_id") != "stylegan":
        return None
    for key in ("secondary_seed",):
        value = parameters.get(key)
        if type(value) is not int or not 0 <= value <= 4294967295:
            return None
    noise = parameters.get("noise_seed")
    if noise is not None and (type(noise) is not int or not 0 <= noise <= 4294967295):
        return None
    for key in ("blend_amount", "truncation_psi"):
        value = parameters.get(key)
        if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 1:
            return None
    return dict(parameters)


#: Checks a model's admission can read whatever it depends on, run at startup.
#: Keyed by model id; absence means there is nothing extra to verify.
PREFLIGHT: dict[str, Callable[[], Any]] = {"deepdream": lambda: (_deepdream_networks(), _staged_networks())}


def preflight(model_id: str) -> None:
    check = PREFLIGHT.get(model_id)
    if check is not None:
        check()


def spec_for(model_id: str) -> ModelSpec:
    spec = SPECS.get(model_id)
    if spec is None:
        raise KeyError(model_id)
    return spec


def served_models(env: dict[str, str] | None = None) -> tuple[str, ...]:
    """Models this deployment actually serves.

    A deployment enables a subset, so the control service should not require a
    worker image for a family nobody asked for. An unset allowlist serves
    everything in the registry; an empty one serves nothing, which is a
    misconfiguration the entrypoint reports rather than papering over.
    """
    import os
    source = os.environ if env is None else env
    raw = source.get("OLD_MODELS_ENABLED_MODELS")
    if raw is None:
        return tuple(sorted(SPECS))
    wanted = {item.strip() for item in raw.split(",") if item.strip()}
    unknown = wanted - set(SPECS)
    if unknown:
        raise KeyError(f"Unknown models in OLD_MODELS_ENABLED_MODELS: {sorted(unknown)}")
    return tuple(sorted(wanted))
