"""Deadline-bounded private image-to-image supervisor. No uploaded paths or URLs."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from .validation import validate_request, validate_source

ROOT = Path('/opt/image-to-image')


def run_to_volume(model_id, prompt, seed, deadline_at, run_id, attempt_id, parameters, source_png, source_sha, volume):
    started = time.monotonic()
    request = dict(model_id=model_id, prompt=prompt, seed=seed, deadline_at=deadline_at,
                   run_id=run_id, attempt_id=attempt_id, parameters=parameters, source_sha256=source_sha)
    profile = validate_request(request)
    validate_source(source_png, source_sha, profile['source_size'])
    with tempfile.TemporaryDirectory(prefix='image-to-image-') as work:
        target = Path(work)
        (target / 'source.png').write_bytes(source_png)
        (target / 'request.json').write_text(json.dumps(request))
        environment = {key: os.environ[key] for key in ('PATH', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES',
            'NVIDIA_VISIBLE_DEVICES', 'NVIDIA_DRIVER_CAPABILITIES', 'LANG') if key in os.environ}
        environment.update({'HOME': work, 'TMPDIR': work, 'PYTHONPATH': str(ROOT), 'TORCH_HOME': '/opt/image-to-image/torch',
            'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1', 'TOKENIZERS_PARALLELISM': 'false',
            'PYTHONNOUSERSITE': '1', 'G41_STAGE_DIR': '/opt/vqgan', 'PYTHONDONTWRITEBYTECODE': '1', 'OMP_NUM_THREADS': '2', 'MKL_NUM_THREADS': '2', 'G41_ALLOW_CUDA': '1'})
        if model_id == 'laion400m':
            environment['GIT_CONFIG_COUNT'] = '3'
            for index, name in enumerate(('latent-diffusion', 'taming-transformers', 'openai-clip')):
                environment[f'GIT_CONFIG_KEY_{index}'] = 'safe.directory'
                environment[f'GIT_CONFIG_VALUE_{index}'] = '/opt/sources/' + name
        for file in [target, *target.iterdir()]:
            os.chown(file, 65534, 65534)
        maximum = 360 if model_id == 'sdxl' else 280
        remaining = min(maximum, deadline_at - time.time() - 3)
        if remaining <= 0:
            raise TimeoutError('Image request expired')
        process = subprocess.Popen([sys.executable, str(ROOT / 'child.py'), work], env=environment,
            cwd=work, start_new_session=True, user=65534, group=65534, extra_groups=[], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            _, error = process.communicate(timeout=remaining)
        except BaseException:
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate()
            raise
        if process.returncode:
            # This is a private worker log; no credentials are present in the child.
            raise RuntimeError('Image child failed: ' + error.decode(errors='replace')[-2500:])
        receipt = json.loads((target / 'receipt.json').read_text())
        png = (target / 'image.png').read_bytes()
        if receipt.get('source_image_sha256') != source_sha or receipt.get('output_sha256') != hashlib.sha256(png).hexdigest():
            raise ValueError('Image receipt does not bind source and output')
        receipt.update({'modal_image_id': os.environ['MODAL_IMAGE_ID'], 'container_digest': None,
                        'total_function_seconds': time.monotonic() - started, 'network_blocked': True})
        destination = Path('/results') / attempt_id
        destination.mkdir(exist_ok=False)
        try:
            (destination / 'image.png').write_bytes(png)
            (destination / 'receipt.json').write_text(json.dumps(receipt))
            if time.time() >= deadline_at:
                raise TimeoutError('Deadline passed before publication')
            volume.commit()
        except BaseException:
            shutil.rmtree(destination)
            volume.commit()
            raise
    return {'attempt_id': attempt_id}
