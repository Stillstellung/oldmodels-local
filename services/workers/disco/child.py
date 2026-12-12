"""Isolated generation child. No credentials, network, or arbitrary model paths."""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import socket
import sys
import time

HERE = Path(__file__).resolve().parent
MODELS = Path('/opt/models/disco')


def generate(request, output, source_image=None, strength=None):
    from integrity import verify_code, verify_weights
    from request import validate_request, MODEL_ID, PRESET_ID, PARAMETERS
    started = time.monotonic()
    validate_request(request)
    deadline = started + request['deadline_at'] - time.time()
    code_digest = verify_code(deadline)
    weights = verify_weights(MODELS, deadline)
    for directory in ('guided-diffusion', 'CLIP', 'ResizeRight'):
        sys.path.insert(0, str(HERE / 'vendor' / directory))
    original_connect = socket.socket.connect
    def offline(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6):
            raise RuntimeError('Network disabled during historical inference')
        return original_connect(sock, address)
    socket.socket.connect = offline
    import torch
    from inference_core import _seed_everything, _load_models, _still_sample
    from presets import get_preset, DISCO_REV
    torch.set_num_threads(2)
    if not torch.cuda.is_available():
        raise RuntimeError('This serving preset requires the coordinated GPU slot')
    device = torch.device('cuda'); preset = get_preset(PRESET_ID)
    if source_image is not None:
        if type(strength) not in (int, float) or not .3 <= strength <= .9: raise ValueError('Invalid image strength')
        preset['skip_steps'] = 50 - int(50 * strength + 0.5)
        preset['init_scale'] = 0
    _seed_everything(request['seed'])
    date_deadline = datetime.fromtimestamp(request['deadline_at'], timezone.utc)
    load_start = time.monotonic()
    model, diffusion, secondary, clips = _load_models(preset, MODELS, device, date_deadline)
    load_seconds = time.monotonic() - load_start
    sampling_start = time.monotonic()
    pil, steps, losses = _still_sample(prompt=request['prompt'], preset=preset, model=model,
        diffusion=diffusion, secondary=secondary, clip_models=clips, device=device, deadline=date_deadline, source_image=source_image)
    inference_seconds = time.monotonic() - sampling_start
    if steps != 50 - preset['skip_steps'] or pil.size != (512, 384) or time.time() >= request['deadline_at']:
        raise RuntimeError('Incomplete sampling or deadline exceeded')
    output = Path(output); output.mkdir(parents=True, exist_ok=True)
    image = output / 'image.png'; pil.save(image, format='PNG')
    png = image.read_bytes()
    receipt = {'model_id': MODEL_ID, 'preset_id': PRESET_ID,
        'run_id': request['run_id'], 'attempt_id': request['attempt_id'], 'prompt': request['prompt'], 'seed': request['seed'],
        'parameters': PARAMETERS, 'status': 'succeeded', 'measurement_kind': 'measured',
        'code_revision': DISCO_REV, 'code_manifest_sha256': code_digest,
        'guided_diffusion_revision': '99afa5eb238f32aadaad38ae7107318ec4d987d3',
        'clip_revision': 'b46f5ac7587d2e1862f8b7b1573179d80dcdd620',
        'resize_right_revision': '510d4d5b67dccf4efdee9f311ed42609a71f17c5',
        'checkpoint_sha256': weights[0]['sha256'], 'checkpoint_bytes': weights[0]['byte_size'],
        'artifact_inventory': weights, 'output_sha256': hashlib.sha256(png).hexdigest(),
        'output_bytes': len(png), 'output_width': 512, 'output_height': 384,
        'steps_planned': 50, 'steps_actual_sampled': steps, 'sampled_steps_label': f'{steps}/50',
        'precision': 'float32', 'sampler': 'original guided-diffusion DDIM',
        'gpu': torch.cuda.get_device_name(), 'cuda': torch.version.cuda, 'python': platform.python_version(),
        'versions': {name: importlib.metadata.version(name) for name in ('torch', 'torchvision', 'numpy', 'Pillow', 'ftfy', 'regex')},
        'load_seconds': load_seconds, 'inference_seconds': inference_seconds,
        'total_function_seconds': time.monotonic() - started,
        'reference_preset_id': 'disco-v5.4.0-live-still-defaults', 'cheap_preset': True,
        'deviations': preset['deviations_from_reference'] + [
            'Reconstructed Python3.10/Torch1.11 environment; original notebook install state not claimed.',
            'Extracted one-image still path; animation, notebook installation and UI omitted.',
            'Seed supplied explicitly; source random_seed. Batch count1; source50.',
            ('Native init_image and skip_steps; optional LPIPS image loss disabled explicitly with init_scale=0.' if source_image is not None else 'LPIPS construction omitted only because init_image=None, so its loss branch is inactive.'),
            'Pinned CLIP packaging import compatibility shim; local checkpoint loading avoids network.',
            'External historical SD checker is separate beta output review, not original Disco math.'],
        'container_digest': None,
        'created_at': datetime.now(timezone.utc).isoformat()}
    (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--request', required=True); parser.add_argument('--output', required=True)
    args = parser.parse_args(); generate(json.loads(Path(args.request).read_text()), args.output)
