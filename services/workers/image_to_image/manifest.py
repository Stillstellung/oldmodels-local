"""Measure the image-mode code actually present in each runtime image."""
import hashlib
from pathlib import Path

SHARED = ('validation.py', 'runtime.py', 'child.py', 'manifest.py', 'sdxl.py', 'sd14.py', 'profiles.json')
EXTRA = {'sdxl': [('base.py', '/opt/sdxl/runtime.py')], 'sd-1-4': [],
         'laion400m': [('laion-run.py', '/opt/worker/run.py')],
         'disco-diffusion': [('disco-child.py', '/opt/disco/child.py'), ('disco-core.py', '/opt/disco/inference_core.py')],
         'vqgan-clip': [('vqgan-runtime.py', '/opt/vqgan-worker/runtime.py')]}


def digest(model_id):
    root = Path(__file__).resolve().parent
    files = [(name, root / name) for name in SHARED] + [(name, Path(path)) for name, path in EXTRA[model_id]]
    value = hashlib.sha256()
    for name, path in sorted(files):
        value.update(name.encode() + b'\0' + hashlib.sha256(path.read_bytes()).digest())
    return value.hexdigest()
