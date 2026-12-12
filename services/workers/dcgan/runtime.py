"""CPU inference for the locked DCGAN bedroom generator."""
import hashlib
import io
import json
import os
import sys
import time
import platform
from pathlib import Path
import numpy as np
import torch
from PIL import Image

from model import Generator

LATENT_DIM = 100
PARAMETERS = {'model_id': 'dcgan', 'width': 64, 'height': 64, 'image_count': 1}


def load_generator(path: Path):
    expected = os.environ.get('DCGAN_GENERATOR_SHA256')
    if not expected or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError('generator artifact hash is missing or does not match DCGAN_GENERATOR_SHA256')
    model = Generator()
    model.load_state_dict(torch.load(path, map_location='cpu', weights_only=True), strict=True)
    model.eval()
    return model


def infer(request_path, work):
    request = json.loads(Path(request_path).read_text())
    if request.get('seed') is None or type(request['seed']) is not int or not 0 <= request['seed'] <= 4294967295:
        raise ValueError('DCGAN requires a uint32 seed')
    path = os.environ.get('DCGAN_GENERATOR_PATH')
    if not path:
        raise RuntimeError('DCGAN_GENERATOR_PATH is not configured')
    load_started = time.perf_counter()
    generator = load_generator(Path(path))
    load_seconds = time.perf_counter() - load_started
    torch.manual_seed(request['seed'])
    inference_started = time.perf_counter()
    with torch.inference_mode():
        image = generator(torch.randn(1, LATENT_DIM, 1, 1))
    inference_seconds = time.perf_counter() - inference_started
    if image.shape != (1, 3, 64, 64) or not torch.isfinite(image).all():
        raise ValueError('invalid generator output')
    rgb = image[0].permute(1, 2, 0).mul(127.5).add(127.5).clamp(0, 255).round().byte().numpy()
    buffer = io.BytesIO(); Image.fromarray(rgb, 'RGB').save(buffer, format='PNG', optimize=False)
    output = buffer.getvalue(); Path(work, 'image.png').write_bytes(output)
    lock = json.loads((Path(__file__).parent / 'artifact-lock.json').read_text())
    lock_digest = hashlib.sha256((Path(__file__).parent / 'artifact-lock.json').read_bytes()).hexdigest()
    Path(work, 'receipt.json').write_text(json.dumps({'model_id': 'dcgan', 'preset_id': 'dcgan-bedroom-64-v1', 'seed': request['seed'], 'parameters': PARAMETERS, 'measurement_kind': 'measured', 'policy_version': 'dcgan-bedroom-v1', 'policy_allowed': True, 'source_checkpoint_sha256': lock['source_sha256'], 'checkpoint_sha256': lock['source_sha256'], 'checkpoint_bytes': lock['source_bytes'], 'source_revision': lock['source_commit'], 'code_revision': 'dcgan-pytorch-cpu-v1', 'artifact_lock_sha256': lock_digest, 'architecture': 'dcgan-64-generator', 'latent_size': 100, 'noise_distribution': 'normal', 'device': 'CPU', 'precision': 'float32', 'versions': {'python': platform.python_version(), 'torch': torch.__version__}, 'load_seconds': load_seconds, 'inference_seconds': inference_seconds, 'fidelity': 'reconstruction', 'output_sha256': hashlib.sha256(output).hexdigest(), 'output_bytes': len(output)}, sort_keys=True))


if __name__ == '__main__':
    infer(sys.argv[1], sys.argv[2])
