"""Original CompVis image-to-image path; the archived SD1.4 checkpoint is unchanged."""
from pathlib import Path
import json
import sys
sys.path[:0] = ['/opt/stable-diffusion', '/opt/taming-transformers', '/opt/openai-clip']
CODE_REV = '21f890f9da3cfbeaba8e2ac3c425ee9e998d5229'
CLIP_CODE_REV = 'd05afc436d78f1c48dc0dbf8e5980a9d471f35f6'
TAMING_REV = '3ba01b241669f5ade541ce990f7650a3b8f65318'
WEIGHTS_REV = 'f0bb45b49990512c454cf2c5670b0952ef2f9c71'
WEIGHTS_SHA = 'fe4efff1e174c627256e44ec2991ba279b3816e364b49f9be2abc0b3ff3f8556'
CLIP_REV = '32bd64288804d66eefd0ccbe215aa642df71cc41'
SAFETY_REV = 'cb41f3a270d63d454d385fc2e4f571c487c253c5'


def infer(prompt, seed, source, strength):
    import hashlib
    import io
    import time
    import importlib.metadata
    import numpy as np
    import torch
    from PIL import Image
    from omegaconf import OmegaConf
    from pytorch_lightning import seed_everything
    from transformers import CLIPTokenizer
    from ldm.util import instantiate_from_config
    from ldm.models.diffusion.ddim import DDIMSampler

    started = time.monotonic()
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
        raise ValueError('Invalid prompt')
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('Invalid seed')
    local_clip = f'/opt/models/hf/models--openai--clip-vit-large-patch14/snapshots/{CLIP_REV}'
    tokenizer = CLIPTokenizer.from_pretrained(local_clip, local_files_only=True)
    token_ids = tokenizer(prompt, truncation=False, add_special_tokens=True)['input_ids']
    if len(token_ids) > 77:
        raise ValueError('Prompt exceeds 77 tokens including special tokens')
    # Hash before entering the historical pickle loader; only the selected publisher artifact is accepted.
    checkpoint = Path('/opt/models/sd-v1-4.ckpt')
    digest = hashlib.sha256()
    with checkpoint.open('rb') as stream:
        while chunk := stream.read(8 * 1024 * 1024): digest.update(chunk)
    if digest.hexdigest() != WEIGHTS_SHA: raise RuntimeError('Checkpoint integrity failure')
    seed_everything(seed)
    config = OmegaConf.load('/opt/stable-diffusion/configs/stable-diffusion/v1-inference.yaml')
    # Pin the constructor's model/tokenizer loads to the staged revision, not a mutable hub main.
    config.model.params.cond_stage_config.params = {'version': local_clip}
    model = instantiate_from_config(config.model)
    state = torch.load(checkpoint, map_location='cpu')
    missing, unexpected = model.load_state_dict(state['state_dict'], strict=False)
    # Training-only EMA/logvar metadata can be unused; missing inference weights cannot.
    if missing: raise RuntimeError(f'Missing model weights: {missing[:8]}')
    del state
    model.cuda().eval()
    sampler = DDIMSampler(model)
    loaded = time.monotonic()
    with torch.no_grad(), torch.autocast('cuda'), model.ema_scope():
        unconditional = model.get_learned_conditioning([''])
        conditioning = model.get_learned_conditioning([prompt])
        sampler.make_schedule(ddim_num_steps=50, ddim_eta=0.0, verbose=False)
        pixels = np.asarray(source.resize((512, 512), Image.Resampling.LANCZOS)).astype(np.float32) / 255.0
        initial = torch.from_numpy(pixels.transpose(2, 0, 1)).unsqueeze(0).cuda() * 2 - 1
        latent = model.get_first_stage_encoding(model.encode_first_stage(initial))
        steps = int(strength * 50)
        encoded = sampler.stochastic_encode(latent, torch.tensor([steps], device='cuda'))
        latents = sampler.decode(encoded, conditioning, steps, unconditional_guidance_scale=7.5,
                                 unconditional_conditioning=unconditional)
        decoded = torch.clamp((model.decode_first_stage(latents) + 1.0) / 2.0, min=0.0, max=1.0)
    pixels = decoded.cpu().permute(0, 2, 3, 1).numpy()
    torch.cuda.synchronize()
    generated = time.monotonic()
    # This private smoke artifact omits the historical watermark; record the deviation explicitly.
    output = io.BytesIO()
    Image.fromarray((pixels[0] * 255).astype('uint8')).save(output, format='PNG')
    png = output.getvalue()
    receipt = {
        'measurement_kind': 'measured', 'model_id': 'sd-1-4', 'fidelity': 'reconstruction',
        'code_revision': CODE_REV, 'clip_code_revision': CLIP_CODE_REV, 'taming_revision': TAMING_REV, 'weights_revision': WEIGHTS_REV,
        'checkpoint_sha256': WEIGHTS_SHA, 'clip_revision': CLIP_REV, 'safety_revision': None,
        'seed': seed, 'prompt': prompt, 'token_count_including_special': len(token_ids),
        'parameters': {'width': 512, 'height': 512, 'steps': 50, 'guidance_scale': 7.5, 'sampler': 'CompVis DDIMSampler', 'image_count': 1},
        'gpu': torch.cuda.get_device_name(), 'cuda': torch.version.cuda,
        'versions': {name: importlib.metadata.version(name) for name in ['torch', 'transformers', 'diffusers', 'numpy', 'pytorch-lightning']},
        'installed_distributions': dict(sorted((dist.metadata['Name'], dist.version) for dist in importlib.metadata.distributions() if dist.metadata['Name'])),
        'precision': 'autocast', 'load_seconds': loaded-started, 'inference_seconds': generated-loaded,
        'total_function_seconds': time.monotonic()-started,
        'output_sha256': hashlib.sha256(png).hexdigest(), 'output_bytes': len(png),
        'unexpected_checkpoint_keys': unexpected, 'watermark': 'omitted for private smoke',
        'safety_check': 'not performed; prompt admission only',
        'output_review': 'original PNG integrity only; no image content classifier',
        'review_pixels': 'original PNG retained without re-encoding',
        'safety_artifact_inventory': [], 'safety_versions': {}, 'safety_review_seconds': 0,
        'artifact_inventory': json.loads(Path('/opt/models/integrity.json').read_text()),
    }
    return png, receipt

