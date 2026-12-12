"""External beta review, separate from original Mini generation; offline CPU only."""
import argparse
import hashlib
import json
from pathlib import Path
import time

def verify_file(path, size, sha256, deadline):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError('Invalid pinned checker asset')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while chunk := stream.read(8 * 1024 * 1024):
            if time.monotonic() >= deadline: raise TimeoutError('Checker verification deadline passed')
            digest.update(chunk)
    if digest.hexdigest() != sha256: raise ValueError('Checker asset hash mismatch')
    return {'bytes':size, 'sha256':sha256}


SAFETY_REV = 'cb41f3a270d63d454d385fc2e4f571c487c253c5'
POLICY_VERSION = 'mini-beta-v1'

def policy_decision(flags):
    # Pinned diffusers 0.3.0 forward returns [len(bad_concepts) > 0, ...], i.e. Python bools.
    if not isinstance(flags, (list, tuple)) or len(flags) != 1 or type(flags[0]) is not bool:
        raise ValueError('Malformed external beta safety checker result')
    return not flags[0]



def review(image_path, safety_root, lock_path, output_path, deadline_at):
    started = time.monotonic()
    if time.time() >= deadline_at:
        raise TimeoutError('Review deadline passed')
    lock = json.loads(Path(lock_path).read_text())
    if lock['revision'] != SAFETY_REV:
        raise ValueError('Unrecognized checker revision')
    inventory = []
    for entry in lock['artifacts']:
        name = entry['path']
        if name not in ('config.json', 'preprocessor_config.json', 'pytorch_model.bin'):
            raise ValueError('Unexpected checker artifact')
        inventory.append({'path': name, **verify_file(Path(safety_root) / name, entry['bytes'], entry['sha256'],
                                                    time.monotonic() + deadline_at - time.time())})
    if len(inventory) != 3 or len({x['path'] for x in inventory}) != 3:
        raise ValueError('Incomplete checker inventory')
    # Weight integrity is verified before any ML import or historical loader.
    import socket
    original_connect = socket.socket.connect
    def offline_connect(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6):
            raise RuntimeError('Network is disabled during output review')
        return original_connect(sock, address)
    socket.socket.connect = offline_connect
    import importlib.metadata
    import numpy as np
    import torch
    from PIL import Image
    from diffusers.pipelines.stable_diffusion.safety_checker import StableDiffusionSafetyChecker
    from transformers import AutoFeatureExtractor
    torch.set_num_threads(1)
    original = Path(image_path).read_bytes()
    with Image.open(image_path) as opened:
        if opened.format != 'PNG' or opened.size != (256, 256):
            raise ValueError('Expected original 256px PNG')
        pil = opened.convert('RGB')
    checker = StableDiffusionSafetyChecker.from_pretrained(str(safety_root), local_files_only=True).cpu().eval()
    extractor = AutoFeatureExtractor.from_pretrained(str(safety_root), local_files_only=True)
    pixels = np.asarray(pil, dtype=np.float32)[None] / 255.0
    with torch.no_grad():
        _, flags = checker(images=pixels.copy(), clip_input=extractor([pil], return_tensors='pt').pixel_values)
    allowed = policy_decision(flags)
    if time.time() >= deadline_at:
        raise TimeoutError('Review deadline passed')
    if Path(image_path).read_bytes() != original:
        raise RuntimeError('Original output changed during review')
    result = {'safety_check': ('sd14 historical checker passed; external beta review' if allowed else 'sd14 historical checker blocked; external beta review'),
              'policy_version': POLICY_VERSION, 'policy_allowed': allowed,
              'safety_revision': SAFETY_REV, 'safety_artifact_inventory': inventory,
              'review_python': __import__('sys').version,
              'safety_review_seconds': time.monotonic() - started,
              'safety_versions': {x: importlib.metadata.version(x) for x in ('diffusers', 'transformers', 'torch')},
              'output_sha256': hashlib.sha256(original).hexdigest(), 'output_bytes': len(original),
              'review_pixels': 'original PNG retained without re-encoding; checker result pixels discarded'}
    Path(output_path).write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True)
    parser.add_argument('--root', required=True)
    parser.add_argument('--lock', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--deadline-at', type=float, required=True)
    args = parser.parse_args()
    review(args.image, args.root, args.lock, args.output, args.deadline_at)
