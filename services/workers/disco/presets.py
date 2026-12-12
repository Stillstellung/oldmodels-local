"""Disco v5.4.0 still presets for G40 (from G36/G32).

Default reference matches G25 live @param still defaults. Declared reference
overrides: seed=42 and n_batches=1. A separately named cheaper reconstruction
preset labels all deviations. G40 selects exactly one cheap fixed SERVING
proposal with every guidance/cutout/precision/secondary knob explicit.
"""
from __future__ import annotations

from copy import deepcopy
from typing import Any, Dict

DISCO_REV = "c8704249481926a126f93741100facbd5471f32b"
DISCO_TAG = "v5.4.0"

# Live still defaults from disco.py @ c8704249 (G25 lock).
_REFERENCE_CORE: Dict[str, Any] = {
    "preset_id": "disco-v5.4.0-live-still-defaults",
    "animation_mode": "None",
    "width": 1280,
    "height": 768,
    "side_x": 1280,
    "side_y": 768,
    "diffusion_model": "512x512_diffusion_uncond_finetune_008100",
    "steps": 250,
    "diffusion_sampling_mode": "ddim",
    "timestep_respacing": "ddim250",
    "diffusion_steps": 1000,
    "eta": 0.8,
    "clip_models": ["ViT-B/32", "ViT-B/16", "RN50"],
    "clip_guidance_scale": 5000,
    "tv_scale": 0,
    "range_scale": 150,
    "sat_scale": 0,
    "cutn_batches": 4,
    "cut_overview": [12] * 400 + [4] * 600,
    "cut_innercut": [4] * 400 + [12] * 600,
    "cut_ic_pow": 1.0,
    "cut_icgray_p": [0.2] * 400 + [0.0] * 600,
    "use_secondary_model": True,
    "secondary_model_id": "secondary_model_imagenet_2",
    "secondary_sha256": "983e3de6f95c88c81b2ca7ebb2c217933be1973b1ff058776b970f901584613a",
    "skip_steps": 10,
    "init_image": None,
    "init_scale": 1000,
    "perlin_init": False,
    "skip_augs": False,
    "clamp_grad": True,
    "clamp_max": 0.05,
    "randomize_class": True,
    "clip_denoised": False,
    "fuzzy_prompt": False,
    "rand_mag": 0.05,
    "use_checkpoint": True,
    "use_vertical_symmetry": False,
    "use_horizontal_symmetry": False,
    "transformation_percent": [0.09],
    "batch_size": 1,
    "n_batches": 1,  # declared reference override (source default 50)
    "seed": 42,  # declared reference override (source default random_seed)
    "precision": "float32",
    "cutout_method": "MakeCutoutsDango",
    "declared_overrides": {
        "seed": {"source_default": "random_seed", "reference_value": 42},
        "n_batches": {"source_default": 50, "reference_value": 1},
    },
}

# Named cheaper reconstruction preset — never silently substituted for the reference.
_CHEAP_SMOKE: Dict[str, Any] = {
    "preset_id": "disco-v5.4.0-cpu-smoke-cheap",
    "animation_mode": "None",
    "width": 512,
    "height": 384,
    "side_x": 512,
    "side_y": 384,
    "diffusion_model": "512x512_diffusion_uncond_finetune_008100",
    "steps": 50,
    "diffusion_sampling_mode": "ddim",
    "timestep_respacing": "ddim50",
    "diffusion_steps": 1000,
    "eta": 0.8,
    "clip_models": ["ViT-B/32", "ViT-B/16", "RN50"],
    "clip_guidance_scale": 5000,
    "tv_scale": 0,
    "range_scale": 150,
    "sat_scale": 0,
    "cutn_batches": 1,
    "cut_overview": [12] * 400 + [4] * 600,
    "cut_innercut": [4] * 400 + [12] * 600,
    "cut_ic_pow": 1.0,
    "cut_icgray_p": [0.2] * 400 + [0.0] * 600,
    "use_secondary_model": True,
    "secondary_model_id": "secondary_model_imagenet_2",
    "secondary_sha256": "983e3de6f95c88c81b2ca7ebb2c217933be1973b1ff058776b970f901584613a",
    "skip_steps": 10,
    "init_image": None,
    "init_scale": 1000,
    "perlin_init": False,
    "skip_augs": False,
    "clamp_grad": True,
    "clamp_max": 0.05,
    "randomize_class": True,
    "clip_denoised": False,
    "fuzzy_prompt": False,
    "rand_mag": 0.05,
    "use_checkpoint": True,
    "use_vertical_symmetry": False,
    "use_horizontal_symmetry": False,
    "transformation_percent": [0.09],
    "batch_size": 1,
    "n_batches": 1,
    "seed": 42,
    "precision": "float32",
    "cutout_method": "MakeCutoutsDango",
    "deviations_from_reference": [
        "width/height 512x384 (reference 1280x768)",
        "steps/timestep_respacing 50/ddim50 (reference 250/ddim250)",
        "cutn_batches 1 (reference 4)",
    ],
    "declared_overrides": {
        "seed": {"source_default": "random_seed", "reference_value": 42},
        "n_batches": {"source_default": 50, "reference_value": 1},
    },
}

# Exact one cheap fixed SERVING proposal (GPU candidate). All knobs explicit.
_SERVING_CHEAP: Dict[str, Any] = {
    "preset_id": "disco-v5.4.0-serving-cheap-t4",
    "animation_mode": "None",
    "width": 512,
    "height": 384,
    "side_x": 512,
    "side_y": 384,
    "diffusion_model": "512x512_diffusion_uncond_finetune_008100",
    "steps": 50,
    "diffusion_sampling_mode": "ddim",
    "timestep_respacing": "ddim50",
    "diffusion_steps": 1000,
    "eta": 0.8,
    "clip_models": ["ViT-B/32", "ViT-B/16", "RN50"],
    "clip_guidance_scale": 5000,
    "tv_scale": 0,
    "range_scale": 150,
    "sat_scale": 0,
    "cutn_batches": 1,
    "cut_overview": [12] * 400 + [4] * 600,
    "cut_innercut": [4] * 400 + [12] * 600,
    "cut_ic_pow": 1.0,
    "cut_icgray_p": [0.2] * 400 + [0.0] * 600,
    "use_secondary_model": True,
    "secondary_model_id": "secondary_model_imagenet_2",
    "secondary_sha256": "983e3de6f95c88c81b2ca7ebb2c217933be1973b1ff058776b970f901584613a",
    "skip_steps": 10,  # actual sampled label 40/50
    "init_image": None,
    "init_scale": 1000,
    "perlin_init": False,
    "skip_augs": False,
    "clamp_grad": True,
    "clamp_max": 0.05,
    "randomize_class": True,
    "clip_denoised": False,
    "fuzzy_prompt": False,
    "rand_mag": 0.05,
    "use_checkpoint": True,
    "use_vertical_symmetry": False,
    "use_horizontal_symmetry": False,
    "transformation_percent": [0.09],
    "batch_size": 1,
    "n_batches": 1,
    "seed": 42,
    "precision": "float32",
    "device_target": "cuda",
    "cutout_method": "MakeCutoutsDango",
    "guidance": {
        "clip_guidance_scale": 5000,
        "tv_scale": 0,
        "range_scale": 150,
        "sat_scale": 0,
        "clamp_grad": True,
        "clamp_max": 0.05,
    },
    "deviations_from_reference": [
        "width/height 512x384 (reference 1280x768)",
        "steps/timestep_respacing 50/ddim50 (reference 250/ddim250)",
        "cutn_batches 1 (reference 4)",
        "serving proposal targets cuda float32; reference Colab mixed env undocumented",
    ],
    "declared_overrides": {
        "seed": {"source_default": "random_seed", "reference_value": 42},
        "n_batches": {"source_default": 50, "reference_value": 1},
    },
    "serving_proposal": True,
    "cheap_preset": True,
}

PRESETS = {
    _REFERENCE_CORE["preset_id"]: _REFERENCE_CORE,
    _CHEAP_SMOKE["preset_id"]: _CHEAP_SMOKE,
    _SERVING_CHEAP["preset_id"]: _SERVING_CHEAP,
}

DEFAULT_PRESET_ID = _REFERENCE_CORE["preset_id"]
SERVING_PRESET_ID = _SERVING_CHEAP["preset_id"]


def get_preset(preset_id: str | None = None) -> Dict[str, Any]:
    pid = preset_id or DEFAULT_PRESET_ID
    if pid not in PRESETS:
        raise ValueError(f"Unknown preset_id: {pid}")
    return deepcopy(PRESETS[pid])
