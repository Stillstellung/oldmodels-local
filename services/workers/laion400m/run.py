"""Offline original CompVis LAION-400M inference. Importing is CPU-only/no I/O.

Use the supervisor entrypoint: a spawned child receives a hard process deadline.
Requires staged, hash-accepted original weights and immutable source checkouts.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

from staging import CODE_REV, TAMING_REV, CLIP_REV, CHECKPOINT_BYTES, SMALL_FILES, valid_digest, verify_file

PRESET = {'width': 256, 'height': 256, 'steps': 50, 'guidance_scale': 5.0, 'sampler': 'CompVis DDIMSampler', 'eta': 0.0, 'image_count': 1, 'precision': 'float32'}


def validate_request(prompt, seed, timeout):
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
        raise ValueError('Prompt must contain 1–500 characters')
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('Seed must be a uint32 integer')
    if type(timeout) is not int or not 1 <= timeout <= 300:
        raise ValueError('Timeout must be 1–300 seconds')


def verify_source(path, revision):
    path = Path(path)
    head = subprocess.check_output(['git', '-C', str(path), 'rev-parse', 'HEAD'], text=True, timeout=10).strip()
    dirty = subprocess.check_output(['git', '-C', str(path), 'status', '--porcelain', '--untracked-files=no'], text=True, timeout=10).strip()
    if head != revision or dirty:
        raise ValueError(f'Unpinned or modified source checkout: {path.name}')


def verified_inventory(root, accepted_sha, deadline):
    valid_digest(accepted_sha)
    inventory = [{'path': 'model.ckpt', **verify_file(root / 'model.ckpt', CHECKPOINT_BYTES, accepted_sha, deadline)}]
    for name, _url, size, digest in SMALL_FILES:
        inventory.append({'path': name, **verify_file(root / name, size, digest, deadline)})
    return inventory


def infer(root, source_root, output, accepted_sha, prompt, seed, timeout, source_image=None, strength=None):
    validate_request(prompt, seed, timeout)
    start = time.monotonic(); deadline = start + timeout
    root, source_root, output = Path(root), Path(source_root), Path(output)
    inventory = verified_inventory(root, accepted_sha, deadline)  # BEFORE torch.load/pickle
    for name, revision in [('latent-diffusion', CODE_REV), ('taming-transformers', TAMING_REV), ('openai-clip', CLIP_REV)]:
        verify_source(source_root / name, revision)
        sys.path.insert(0, str(source_root / name))
    os.environ.update({'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1', 'TOKENIZERS_PARALLELISM': 'false', 'PYTHONDONTWRITEBYTECODE': '1'})
    # In addition to provider block_network, reject any Python internet socket.
    import socket
    original_connect = socket.socket.connect
    def offline_connect(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6):
            raise RuntimeError('Network is disabled during inference')
        return original_connect(sock, address)
    socket.socket.connect = offline_connect
    import importlib.metadata
    import random
    import numpy as np
    import torch
    from PIL import Image
    from omegaconf import OmegaConf
    from transformers import BertTokenizerFast
    from ldm.util import instantiate_from_config
    from ldm.models.diffusion.ddim import DDIMSampler
    if not torch.cuda.is_available():
        raise RuntimeError('CUDA is required for this bounded smoke; no CPU generation fallback')
    tokenizer = BertTokenizerFast.from_pretrained(str(root / 'bert'), local_files_only=True)
    token_count = len(tokenizer(prompt, truncation=False, add_special_tokens=True)['input_ids'])
    if token_count > 77:
        raise ValueError('Prompt exceeds 77 BERT tokens including special tokens; no silent truncation')
    random.seed(seed); np.random.seed(seed); torch.manual_seed(seed); torch.cuda.manual_seed_all(seed)
    config = OmegaConf.load(root / 'config.yaml')
    if config.model.params.cond_stage_config.target != 'ldm.modules.encoders.modules.BERTEmbedder':
        raise ValueError('Expected original learned BERT conditioning, not an SD substitute')
    # Original BERTEmbedder explicitly supports pre-tokenized inputs. This avoids
    # its mutable bert-base-uncased lookup; learned encoder weights still come
    # entirely from the original 1.45B checkpoint.
    config.model.params.cond_stage_config.params.use_tokenizer = False
    model = instantiate_from_config(config.model)
    checkpoint = torch.load(root / 'model.ckpt', map_location='cpu')
    missing, unexpected = model.load_state_dict(checkpoint['state_dict'], strict=False)
    if missing:
        raise RuntimeError(f'Missing inference weights: {missing[:8]}')
    del checkpoint
    model = model.cuda().eval()  # float32 matches the original script, no autocast
    sampler = DDIMSampler(model)
    loaded = time.monotonic()
    def check_deadline(*_args, **_kwargs):
        if time.monotonic() >= deadline:
            raise TimeoutError('Inference deadline exceeded')
    def tokens(text):
        return tokenizer([text], truncation=False, max_length=77, padding='max_length', return_tensors='pt')['input_ids'].cuda()
    with torch.no_grad(), model.ema_scope():
        check_deadline()
        conditioning = model.get_learned_conditioning(tokens(prompt))
        unconditional = model.get_learned_conditioning(tokens(''))
        if source_image is None:
            latents, _ = sampler.sample(S=50, conditioning=conditioning, batch_size=1, shape=[4, 32, 32], verbose=False,
                unconditional_guidance_scale=5.0, unconditional_conditioning=unconditional, eta=0.0, callback=check_deadline)
        else:
            if type(strength) not in (int, float) or not .3 <= strength <= .9:
                raise ValueError('Unsupported image strength')
            sampler.make_schedule(ddim_num_steps=50, ddim_eta=0.0, verbose=False)
            pixels = np.asarray(source_image.resize((256, 256), Image.Resampling.LANCZOS)).astype(np.float32) / 255.0
            initial = torch.from_numpy(pixels.transpose(2, 0, 1)).unsqueeze(0).cuda() * 2 - 1
            latent = model.get_first_stage_encoding(model.encode_first_stage(initial))
            steps = int(50 * strength + 0.5)
            timestep = int(sampler.ddim_timesteps[steps - 1])
            encoded = model.q_sample(latent, torch.tensor([timestep], device='cuda'))
            # Pinned ddim_sampling subtracts one from the supplied subset length.
            latents, _ = sampler.ddim_sampling(conditioning, latent.shape, x_T=encoded, timesteps=steps + 1,
                unconditional_guidance_scale=5.0, unconditional_conditioning=unconditional, callback=check_deadline)
        decoded = model.decode_first_stage(latents)
        if not torch.isfinite(decoded).all():
            raise RuntimeError('Non-finite decoder output')
        decoded = torch.clamp((decoded + 1.0) / 2.0, min=0.0, max=1.0)
        pixels = (255.0 * decoded[0].cpu().numpy().transpose(1, 2, 0)).astype(np.uint8)
    torch.cuda.synchronize(); check_deadline()
    output.mkdir(parents=True, exist_ok=True)
    destination = output / 'image.png'
    if destination.exists():
        raise FileExistsError('Refusing to overwrite an existing smoke image')
    Image.fromarray(pixels).save(destination, format='PNG')
    png = destination.read_bytes()
    receipt = {'measurement_kind': 'measured', 'model_id': 'laion400m-ldm', 'fidelity': 'reconstruction',
        'code_revision': CODE_REV, 'taming_revision': TAMING_REV, 'clip_code_revision': CLIP_REV,
        'checkpoint_sha256': accepted_sha, 'checkpoint_hash_basis': 'operator-accepted author-host bytes; no publisher SHA-256 available',
        'prompt': prompt, 'seed': seed, 'token_count_including_special': token_count, 'parameters': PRESET,
        'gpu': torch.cuda.get_device_name(), 'cuda': torch.version.cuda, 'python': sys.version, 'load_seconds': loaded-start,
        'inference_seconds': time.monotonic()-loaded, 'total_seconds': time.monotonic()-start,
        'output_sha256': hashlib.sha256(png).hexdigest(), 'output_bytes': len(png), 'artifact_inventory': inventory,
        'unexpected_checkpoint_keys': unexpected,
        'installed_distributions': dict(sorted((dist.metadata['Name'], dist.version) for dist in importlib.metadata.distributions() if dist.metadata['Name'])),
        'deviations': ['Python3.10/torch1.11 reconstruction rather than original Python3.8/torch1.7', 'One256px image instead of README4x4 grid', 'Explicit seed; reject prompts beyond77tokens rather than silently truncate', 'Pinned external BERT tokenization through original use_tokenizer=False interface'],
        'output_review': 'not performed; private recovery artifact, not public serving clearance', 'watermark': 'none in original LDM script'}
    (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print('LAION-400M recovery image and receipt saved.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--source-root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--accepted-sha256', required=True)
    parser.add_argument('--prompt', default='A blue ceramic teapot on a wooden table')
    parser.add_argument('--seed', type=int, default=12345)
    parser.add_argument('--timeout', type=int, default=300)
    parser.add_argument('--child', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    validate_request(args.prompt, args.seed, args.timeout); valid_digest(args.accepted_sha256)
    if args.child:
        infer(args.root, args.source_root, args.output, args.accepted_sha256, args.prompt, args.seed, args.timeout)
        return
    # Bound the whole child, including imports, artifact hashes and CUDA work.
    command = [sys.executable, str(Path(__file__).resolve()), *sys.argv[1:], '--child']
    process = subprocess.Popen(command, start_new_session=True)
    try:
        code = process.wait(timeout=args.timeout)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        os.killpg(process.pid, signal.SIGKILL); process.wait()
        raise TimeoutError('Worker killed at hard deadline; no retry was started')
    if code:
        raise SystemExit(code)


if __name__ == '__main__':
    main()
