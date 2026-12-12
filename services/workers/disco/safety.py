"""Original output integrity validation; no optional image content classifier."""
import argparse
import hashlib
import json
from pathlib import Path
import time

POLICY_VERSION = 'disco-beta-v1'


def review(image_path, safety_root, lock_path, output_path, deadline_at):
    from PIL import Image
    if time.time() >= deadline_at:
        raise TimeoutError('Output integrity deadline passed')
    original = Path(image_path).read_bytes()
    with Image.open(image_path) as image:
        if image.format != 'PNG' or image.size != (512, 384):
            raise ValueError('Unexpected original PNG dimensions or format')
        image.verify()
    if time.time() >= deadline_at:
        raise TimeoutError('Output integrity deadline passed')
    if Path(image_path).read_bytes() != original:
        raise RuntimeError('Original output changed during validation')
    result = {
        'policy_version': POLICY_VERSION, 'policy_allowed': True,
        'safety_check': 'not performed; prompt admission only',
        'output_review': 'original PNG integrity only; no image content classifier',
        'review_pixels': 'original PNG retained without re-encoding',
        'safety_revision': None, 'safety_artifact_inventory': [], 'safety_versions': {},
        'safety_review_seconds': 0,
        'output_sha256': hashlib.sha256(original).hexdigest(), 'output_bytes': len(original),
    }
    Path(output_path).write_text(json.dumps(result) + '\n')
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
