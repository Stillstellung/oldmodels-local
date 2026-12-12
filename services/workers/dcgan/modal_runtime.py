"""Secretless CPU Modal image for the original DCGAN bedroom generator."""
import json
import os
import subprocess
import sys
import tempfile
import time
import re
from pathlib import Path
import modal
from .stage import stage

if modal.is_local():
    here = Path(__file__).parent
    image = (modal.Image.debian_slim(python_version='3.10')
        .pip_install('numpy==2.0.2', 'Pillow==11.3.0', 'torchfile==0.1.0')
        .pip_install('torch==2.8.0', index_url='https://download.pytorch.org/whl/cpu')
        .add_local_file(str(here / 'artifact-lock.json'), '/opt/dcgan/artifact-lock.json', copy=True)
        .add_local_file(str(here / 'convert.py'), '/opt/dcgan/convert.py', copy=True)
        .add_local_file(str(here / 'model.py'), '/opt/dcgan/model.py', copy=True)
        .run_function(stage, kwargs={'root': '/opt/dcgan'}, timeout=180, cpu=2, memory=4096)
        .add_local_file(str(here / 'runtime.py'), '/opt/dcgan/runtime.py', copy=True)
        .env({'PYTHONHASHSEED': '0'}))
else:
    image = None


def run_to_volume(seed, deadline_at, run_id, attempt_id, volume):
    if any(type(value) is not str or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', value) for value in (run_id, attempt_id)): raise ValueError('Invalid run identity')
    if type(seed) is not int or not 0 <= seed <= 4294967295: raise ValueError('Invalid seed')
    if type(deadline_at) not in (float, int) or deadline_at <= time.time(): raise ValueError('Invalid deadline')
    function_started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix='dcgan-') as work:
        work = Path(work); (work / 'request.json').write_text(json.dumps({'seed': seed}))
        remaining = min(90, deadline_at - time.time() - 2)
        if remaining <= 0: raise TimeoutError('Deadline before generation')
        env = {**os.environ, 'DCGAN_GENERATOR_PATH': '/opt/dcgan/netG.pt', 'DCGAN_GENERATOR_SHA256': json.loads(Path('/opt/dcgan/conversion.json').read_text())['converted_sha256']}
        subprocess.run([sys.executable, '/opt/dcgan/runtime.py', str(work / 'request.json'), str(work)], check=True, timeout=remaining, env=env)
        if time.time() >= deadline_at: raise TimeoutError('Deadline before publication')
        destination = Path('/results') / attempt_id; destination.mkdir(exist_ok=False)
        receipt = json.loads((work / 'receipt.json').read_text()); receipt.update({'run_id': run_id, 'attempt_id': attempt_id, 'modal_image_id': os.environ.get('MODAL_IMAGE_ID'), 'container_digest': None, 'total_function_seconds': time.perf_counter() - function_started})
        (destination / 'image.png').write_bytes((work / 'image.png').read_bytes()); (destination / 'receipt.json').write_text(json.dumps(receipt, sort_keys=True)); volume.commit()
    return {'attempt_id': attempt_id}
