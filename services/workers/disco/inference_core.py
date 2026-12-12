"""G40 still inference extracted from pinned Disco v5.4.0; math retained."""
from __future__ import annotations
import random
from pathlib import Path
from typing import Any, Dict, List
from deadline import check_deadline
from still_core import (NORMALIZE, MakeCutoutsDango, SecondaryDiffusionImageNet2, alpha_sigma_to_t, model_config_512, parse_prompt, range_loss, spherical_dist_loss, tv_loss)
class MissingWeightError(RuntimeError): pass
class InferenceError(RuntimeError): pass
def _safe_torch_load(path: Path):
    """Deserialize only after caller has hash-verified the file. No network."""
    import torch

    path = Path(path)
    if not path.is_file():
        raise MissingWeightError(f"missing checkpoint file: {path}")
    # Prefer weights_only when available (torch>=2.0); fall back for older.
    try:
        return torch.load(str(path), map_location="cpu", weights_only=True)
    except TypeError:
        return torch.load(str(path), map_location="cpu")

def _seed_everything(seed: int) -> None:
    random.seed(seed)
    try:
        import numpy as np

        np.random.seed(seed)
    except ImportError:
        pass
    import torch

    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
        torch.backends.cudnn.deterministic = True

def _load_models(preset: Dict[str, Any], model_dir: Path, device, deadline):
    import torch
    import clip
    from guided_diffusion.script_util import create_model_and_diffusion, model_and_diffusion_defaults

    check_deadline(deadline, "before_model_construct")

    cfg = model_and_diffusion_defaults()
    cfg.update(model_config_512(use_checkpoint=preset["use_checkpoint"], use_fp16=False))
    cfg["timestep_respacing"] = preset["timestep_respacing"]
    cfg["diffusion_steps"] = preset["diffusion_steps"]

    check_deadline(deadline, "before_create_model_and_diffusion")
    model, diffusion = create_model_and_diffusion(**cfg)
    ckpt = model_dir / "512x512_diffusion_uncond_finetune_008100.pt"
    model.load_state_dict(_safe_torch_load(ckpt))
    model.eval().requires_grad_(False).to(device)

    secondary = None
    if preset["use_secondary_model"]:
        check_deadline(deadline, "before_secondary_load")
        secondary = SecondaryDiffusionImageNet2()
        secondary.load_state_dict(
            _safe_torch_load(model_dir / "secondary_model_imagenet_2.pth")
        )
        secondary.eval().requires_grad_(False).to(device)

    # Offline CLIP: point download root at model_dir and use filenames
    # clip.load normally downloads; we load state from staged files via clip.load
    # with download_root=model_dir (CLIP looks up by URL hash filename).
    clip_models = []
    name_to_file = {
        "ViT-B/32": "ViT-B-32.pt",
        "ViT-B/16": "ViT-B-16.pt",
        "RN50": "RN50.pt",
    }
    for name in preset["clip_models"]:
        check_deadline(deadline, f"before_clip_load:{name}")
        # Ensure expected filename exists (already hash-checked)
        fname = name_to_file[name]
        local = model_dir / fname
        if not local.is_file():
            raise MissingWeightError(f"CLIP weight missing: {fname}")
        # Load by absolute path so clip.load does not call _download (API mismatch fix)
        m, _pre = clip.load(str(local.resolve()), device=device, jit=False)
        clip_models.append(m.float().eval().requires_grad_(False))

    return model, diffusion, secondary, clip_models

def _still_sample(
    *,
    prompt: str,
    preset: Dict[str, Any],
    model,
    diffusion,
    secondary,
    clip_models,
    device,
    deadline,
    source_image=None,
) -> "Any":  # PIL.Image
    import torch
    import clip
    from PIL import Image

    frames = [p.strip() for p in prompt.split("|") if p.strip()] or [prompt]
    # Disco text_prompts are a list; accept single string or | -separated
    frame_prompt = frames

    model_stats = []
    for clip_model in clip_models:
        stat = {"clip_model": clip_model, "target_embeds": [], "weights": []}
        for pr in frame_prompt:
            txt, weight = parse_prompt(pr)
            emb = clip_model.encode_text(clip.tokenize(txt).to(device)).float()
            stat["target_embeds"].append(emb)
            stat["weights"].append(weight)
        stat["target_embeds"] = torch.cat(stat["target_embeds"])
        stat["weights"] = torch.tensor(stat["weights"], device=device)
        if stat["weights"].sum().abs() < 1e-3:
            raise InferenceError("prompt weights must not sum to 0")
        stat["weights"] /= stat["weights"].sum().abs()
        model_stats.append(stat)

    init = None
    if source_image is not None:
        from torchvision.transforms import functional as TF
        init = TF.to_tensor(source_image.resize((preset['side_x'], preset['side_y']), Image.Resampling.LANCZOS)).unsqueeze(0).to(device).mul(2).sub(1)
        if preset['init_scale'] != 0:
            raise ValueError('Image mode requires the recorded init_scale=0 profile')
    # LPIPS intentionally not constructed (see module docstring)

    skip_steps = preset["skip_steps"]
    cur_t_box = {"cur_t": None}
    loss_values: List[float] = []

    cut_overview = preset["cut_overview"]
    cut_innercut = preset["cut_innercut"]
    cut_ic_pow = preset["cut_ic_pow"]
    cut_icgray_p = preset["cut_icgray_p"]
    clip_guidance_scale = preset["clip_guidance_scale"]
    tv_scale = preset["tv_scale"]
    range_scale = preset["range_scale"]
    sat_scale = preset["sat_scale"]
    cutn_batches = preset["cutn_batches"]
    use_secondary = preset["use_secondary_model"]
    skip_augs = preset["skip_augs"]
    clamp_grad = preset["clamp_grad"]
    clamp_max = preset["clamp_max"]

    def cond_fn(x, t, y=None):
        with torch.enable_grad():
            x_is_NaN = False
            x = x.detach().requires_grad_()
            n = x.shape[0]
            cur_t = cur_t_box["cur_t"]
            if use_secondary:
                alpha = torch.tensor(
                    diffusion.sqrt_alphas_cumprod[cur_t], device=device, dtype=torch.float32
                )
                sigma = torch.tensor(
                    diffusion.sqrt_one_minus_alphas_cumprod[cur_t],
                    device=device,
                    dtype=torch.float32,
                )
                cosine_t = alpha_sigma_to_t(alpha, sigma)
                out = secondary(x, cosine_t[None].repeat([n])).pred
                fac = diffusion.sqrt_one_minus_alphas_cumprod[cur_t]
                x_in = out * fac + x * (1 - fac)
                x_in_grad = torch.zeros_like(x_in)
            else:
                my_t = torch.ones([n], device=device, dtype=torch.long) * cur_t
                out = diffusion.p_mean_variance(
                    model, x, my_t, clip_denoised=False, model_kwargs={"y": y}
                )
                fac = diffusion.sqrt_one_minus_alphas_cumprod[cur_t]
                x_in = out["pred_xstart"] * fac + x * (1 - fac)
                x_in_grad = torch.zeros_like(x_in)

            for model_stat in model_stats:
                for _i in range(cutn_batches):
                    t_int = int(t.item()) + 1
                    try:
                        input_resolution = model_stat["clip_model"].visual.input_resolution
                    except Exception:
                        input_resolution = 224
                    cuts = MakeCutoutsDango(
                        input_resolution,
                        Overview=cut_overview[1000 - t_int],
                        InnerCrop=cut_innercut[1000 - t_int],
                        IC_Size_Pow=cut_ic_pow,
                        IC_Grey_P=cut_icgray_p[1000 - t_int],
                    )
                    clip_in = NORMALIZE(cuts(x_in.add(1).div(2), skip_augs=skip_augs))
                    image_embeds = model_stat["clip_model"].encode_image(clip_in).float()
                    dists = spherical_dist_loss(
                        image_embeds.unsqueeze(1), model_stat["target_embeds"].unsqueeze(0)
                    )
                    dists = dists.view(
                        [cut_overview[1000 - t_int] + cut_innercut[1000 - t_int], n, -1]
                    )
                    losses = dists.mul(model_stat["weights"]).sum(2).mean(0)
                    loss_values.append(losses.sum().item())
                    x_in_grad += (
                        torch.autograd.grad(losses.sum() * clip_guidance_scale, x_in)[0]
                        / cutn_batches
                    )
            tv_losses = tv_loss(x_in)
            if use_secondary:
                range_losses = range_loss(out)
            else:
                range_losses = range_loss(out["pred_xstart"])
            sat_losses = torch.abs(x_in - x_in.clamp(min=-1, max=1)).mean()
            loss = (
                tv_losses.sum() * tv_scale
                + range_losses.sum() * range_scale
                + sat_losses.sum() * sat_scale
            )
            # init LPIPS branch omitted: init is None on default still path
            x_in_grad += torch.autograd.grad(loss, x_in)[0]
            if torch.isnan(x_in_grad).any() == False:
                grad = -torch.autograd.grad(x_in, x, x_in_grad)[0]
            else:
                x_is_NaN = True
                grad = torch.zeros_like(x)
            if clamp_grad and not x_is_NaN:
                magnitude = grad.square().mean().sqrt()
                return grad * magnitude.clamp(max=clamp_max) / magnitude
            return grad

    def symmetry_fn(x):
        return x  # symmetries off in default preset

    cur_t_box["cur_t"] = diffusion.num_timesteps - skip_steps - 1
    sample_fn = (
        diffusion.ddim_sample_loop_progressive
        if preset["diffusion_sampling_mode"] == "ddim"
        else diffusion.plms_sample_loop_progressive
    )

    final_image = None
    step_count = 0
    samples = sample_fn(
        model,
        (preset["batch_size"], 3, preset["side_y"], preset["side_x"]),
        clip_denoised=preset["clip_denoised"],
        model_kwargs={},
        cond_fn=cond_fn,
        progress=False,
        skip_timesteps=skip_steps,
        init_image=init,
        randomize_class=preset["randomize_class"],
        eta=preset["eta"],
        transformation_fn=symmetry_fn,
        transformation_percent=preset["transformation_percent"],
    )
    for j, sample in enumerate(samples):
        check_deadline(deadline, f"between_steps:{j}")
        cur_t_box["cur_t"] -= 1
        step_count = j + 1
        for image in sample["pred_xstart"]:
            final_image = image
    if final_image is None:
        raise InferenceError("sampling produced no image")
    import torchvision.transforms.functional as TF

    pil = TF.to_pil_image(final_image.add(1).div(2).clamp(0, 1))
    return pil, step_count, loss_values
