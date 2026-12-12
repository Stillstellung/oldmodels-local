"""One fixed real label image, author UNet, CPU-only, no checkpoint fallback."""
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import sys
import time
if __package__:
    from .stage import REVISION, CODE_SHA, WEIGHTS_SHA, WEIGHTS_BYTES, digest
else:
    from stage import REVISION, CODE_SHA, WEIGHTS_SHA, WEIGHTS_BYTES, digest

SOURCE_ID = 'pix2pix-facades-testb-1'
REFERENCE_SOURCE_ID = 'facades-testB-1'
SOURCE_SHA = 'bb008b2e9d1a9a57e47be87512a693b100d6167c8d054dd6a64b31f1e999f55d'
PRESET_ID = 'facades-label2photo-256-eval-v1'
ID = re.compile(r'[a-z0-9][a-z0-9._-]{0,95}')


def validate_request(request):
    if not isinstance(request, dict) or not {'run_id', 'attempt_id', 'source_image_id', 'seed', 'deadline_at'} <= set(request) <= {'run_id', 'attempt_id', 'source_image_id', 'seed', 'deadline_at', 'source_image_sha256'}:
        raise ValueError('Invalid request fields')
    if any(not isinstance(request[key], str) or not ID.fullmatch(request[key]) for key in ['run_id', 'attempt_id']):
        raise ValueError('Invalid request identity')
    if request['source_image_id'] != SOURCE_ID:
        if not isinstance(request['source_image_id'], str) or not re.fullmatch(r'upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}', request['source_image_id']) or not isinstance(request.get('source_image_sha256'), str) or not re.fullmatch(r'[a-f0-9]{64}', request['source_image_sha256']): raise ValueError('Unsupported source')
    elif 'source_image_sha256' in request: raise ValueError('Unexpected fixed-source hash')
    if type(request['seed']) is not int or not 0 <= request['seed'] <= 4294967295: raise ValueError('Invalid seed')
    deadline = request['deadline_at']
    if type(deadline) not in (float, int) or not math.isfinite(deadline) or deadline <= time.time():
        raise ValueError('Expired or invalid deadline')
    return request


def verify_assets(root, source, source_sha=SOURCE_SHA):
    checkpoint = Path(root) / 'facades_label2photo.pth'
    code = Path(root) / 'networks.py'
    if checkpoint.stat().st_size != WEIGHTS_BYTES or digest(checkpoint) != WEIGHTS_SHA:
        raise ValueError('Checkpoint identity mismatch before deserialize')
    if digest(code) != CODE_SHA: raise ValueError('Author code hash mismatch before import')
    if digest(source) != source_sha: raise ValueError('Source identity mismatch')
    return checkpoint, code


def main():
    request = validate_request(json.loads(Path(sys.argv[1]).read_text()))
    root, output = Path(sys.argv[2]), Path(sys.argv[3])
    source = Path(os.environ.get('PIX2PIX_SOURCE_DIR', Path(__file__).parent / 'sources')) / (REFERENCE_SOURCE_ID + '.png')
    drawn = request['source_image_id'] != SOURCE_ID
    source_sha = request['source_image_sha256'] if drawn else SOURCE_SHA
    if drawn: source = Path(os.environ['PIX2PIX_PRIVATE_SOURCE'])
    started = time.monotonic()
    checkpoint, code = verify_assets(root, source, source_sha)
    if drawn:
        from PIL import Image
        if source.is_symlink() or source.stat().st_size > 1024 * 1024: raise ValueError('Invalid private map')
        with Image.open(source) as label:
            if label.format != 'PNG' or label.mode != 'RGB' or label.size != (512, 512): raise ValueError('Invalid private map dimensions')
            allowed = {tuple(x['rgb']) for x in json.loads((root / 'palette.json').read_text())['colors']}
            colors = label.getcolors(13)
            if colors is None or any(color not in allowed for _, color in colors): raise ValueError('Not a facade palette map')
    import torch
    import numpy as np
    import PIL
    from PIL import Image
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    torch.manual_seed(request['seed'])
    module_spec = importlib.util.spec_from_file_location('author_pix2pix_networks', code)
    networks = importlib.util.module_from_spec(module_spec)
    module_spec.loader.exec_module(networks)
    net = networks.define_G(3, 3, 64, 'unet_256', 'batch', use_dropout=True, init_type='normal', init_gain=0.02)
    state = torch.load(str(checkpoint), map_location='cpu', weights_only=True)
    if hasattr(state, '_metadata'): del state._metadata
    net.load_state_dict(state, strict=True)
    del state
    net.eval().requires_grad_(False)
    loaded = time.monotonic()
    if time.time() >= request['deadline_at']: raise TimeoutError('Deadline before forward')
    with Image.open(source) as image:
        pixels = np.array(image.convert('RGB').resize((256, 256), Image.Resampling.NEAREST if drawn else Image.Resampling.BICUBIC), copy=True)
    # Exact ToTensor -> Normalize(.5,.5) arithmetic without importing torchvision.
    tensor = torch.from_numpy(pixels).permute(2, 0, 1).contiguous().to(dtype=torch.float32).div(255).sub(.5).div(.5).unsqueeze(0)
    with torch.inference_mode(): generated = net(tensor)
    if tuple(generated.shape) != (1, 3, 256, 256) or not torch.isfinite(generated).all(): raise ValueError('Invalid native output')
    array = (np.transpose(generated[0].float().numpy(), (1, 2, 0)) + 1) / 2.0 * 255.0
    if time.time() >= request['deadline_at']: raise TimeoutError('Deadline before publication')
    output.mkdir(parents=True, exist_ok=True)
    target = output / 'image.png'
    Image.fromarray(array.astype(np.uint8)).save(target)
    png = target.read_bytes()
    receipt = {**{key: request[key] for key in ['run_id', 'attempt_id', 'source_image_id', 'seed']},
        'measurement_kind': 'measured', 'model_id': 'pix2pix', 'fidelity': 'reconstruction',
        'preset_id': PRESET_ID, 'code_revision': REVISION, 'network_code_sha256': CODE_SHA,
        'checkpoint_sha256': WEIGHTS_SHA, 'checkpoint_bytes': WEIGHTS_BYTES, 'publisher_sha256': None,
        'source_sha256': source_sha, 'reference_source_id': None if drawn else REFERENCE_SOURCE_ID,
        'parameters': {'direction': 'BtoA', 'netG': 'unet_256', 'norm': 'batch',
            'width': 256, 'height': 256, 'image_count': 1, 'eval_mode': True, 'use_dropout': True,
            'preprocess': 'resize_and_crop', 'no_flip': True},
        'device': 'cpu', 'precision': 'float32', 'versions': {'torch': torch.__version__, 'numpy': np.__version__, 'pillow': PIL.__version__},
        'python': sys.version.split()[0], 'load_seconds': loaded - started,
        'inference_seconds': time.monotonic() - loaded, 'total_function_seconds': time.monotonic() - started,
        'output_sha256': hashlib.sha256(png).hexdigest(), 'output_bytes': len(png),
        'deviations': ['Author PyTorch port, not original Lua/Torch runtime',
            'Evaluation mode uses batch-normalization running statistics and disables dropout',
            'User-drawn facade palette; nearest-neighbor resize from private 512px map' if drawn else 'Fixed real Berkeley-prepared label; seed does not change deterministic evaluation output',
            'CPU reconstruction; PIL/Torch reproduce fixed author ToTensor/Normalize arithmetic without torchvision'],
        'review_status': 'private smoke; no public policy approval asserted'}
    (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')


if __name__ == '__main__': main()
