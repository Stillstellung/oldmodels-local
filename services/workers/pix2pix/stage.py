"""Acquire only the recovered publisher archive and one pinned author code file."""
import hashlib
import json
from pathlib import Path
import urllib.request

REVISION = '2a7afba2895d52556dd5dfe07e8555ef657ced6f'
WEIGHTS_SHA = 'f0f0d1cc1400b5d38f1f712ded5e90e438ffe03ceb6289374ec2dcfa146e05a6'
WEIGHTS_BYTES = 217704720
WEIGHTS_URL = 'https://web.archive.org/web/20240317201054id_/http://efrosgans.eecs.berkeley.edu/pix2pix/models-pytorch/facades_label2photo.pth'
CODE_URL = 'https://raw.githubusercontent.com/junyanz/pytorch-CycleGAN-and-pix2pix/' + REVISION + '/models/networks.py'
CODE_SHA = '2bfcb7adb19f7b7ff6fd8dd76e313200acf000e96784b920658a62e1a11fc04f'


def digest(path):
    sha = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b''): sha.update(block)
    return sha.hexdigest()


def fetch(url, destination, maximum, expected_sha=None, expected_size=None):
    if destination.is_file() and expected_sha and digest(destination) == expected_sha:
        if expected_size is None or destination.stat().st_size == expected_size: return
    part = destination.with_suffix('.partial')
    total = 0
    try:
        with urllib.request.urlopen(url, timeout=45) as response, part.open('wb') as output:
            while True:
                block = response.read(1024 * 1024)
                if not block: break
                total += len(block)
                if total > maximum: raise ValueError('Artifact exceeds byte limit')
                output.write(block)
        if expected_size is not None and total != expected_size: raise ValueError('Wrong checkpoint size')
        if expected_sha and digest(part) != expected_sha: raise ValueError('Wrong checkpoint hash')
        part.replace(destination)
    finally:
        if part.exists(): part.unlink()


def stage(root):
    root = Path(root); root.mkdir(parents=True, exist_ok=True)
    fetch(WEIGHTS_URL, root / 'facades_label2photo.pth', WEIGHTS_BYTES, WEIGHTS_SHA, WEIGHTS_BYTES)
    fetch(CODE_URL, root / 'networks.py', 100000, CODE_SHA)
    inventory = {'checkpoint_sha256': digest(root / 'facades_label2photo.pth'),
        'checkpoint_bytes': WEIGHTS_BYTES, 'publisher_sha256': None,
        'checkpoint_accession': WEIGHTS_URL, 'code_revision': REVISION,
        'network_code_sha256': digest(root / 'networks.py')}
    (root / 'integrity.json').write_text(json.dumps(inventory, indent=2) + '\n')
    return inventory


if __name__ == '__main__':
    import sys
    print(json.dumps(stage(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / '.stage'), indent=2))
