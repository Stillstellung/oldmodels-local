"""Hard-supervised private Disco adapter; generation and review use separate children."""
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path('/opt/disco') if Path('/opt/disco').is_dir() else Path(__file__).resolve().parent
MODELS = Path('/opt/models/disco')


def child_environment(work):
    allowed = ('PATH', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES', 'NVIDIA_VISIBLE_DEVICES', 'NVIDIA_DRIVER_CAPABILITIES', 'LANG', 'LC_ALL')
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    env.update({'HOME': str(work), 'TMPDIR': str(work), 'PYTHONPATH': str(HERE),
                'PYTHONNOUSERSITE': '1', 'PYTHONDONTWRITEBYTECODE': '1',
                'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1', 'TOKENIZERS_PARALLELISM': 'false',
                'OMP_NUM_THREADS': '2', 'MKL_NUM_THREADS': '2'})
    return env


def supervised(command, work, deadline):
    remaining = deadline - time.time() - 1
    if remaining <= 0:
        raise TimeoutError('No time remains for supervised child')
    # No prompt or credential-bearing stdout is returned. Bounded process group lifetime.
    with open(os.devnull, 'wb') as quiet:
        process = subprocess.Popen(command, cwd=work, env=child_environment(work),
            stdout=quiet, stderr=quiet, start_new_session=True,
            user=65534 if os.geteuid() == 0 else None, group=65534 if os.geteuid() == 0 else None)
        try:
            code = process.wait(timeout=remaining)
            if code:
                raise RuntimeError('Disco child failed with exit status ' + str(code))
        except BaseException:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=5)
            raise


def run_to_volume(prompt, seed, deadline_at, run_id, attempt_id, volume):
    from integrity import verify_code
    from request import validate_request
    request = dict(prompt=prompt, seed=seed, deadline_at=deadline_at, run_id=run_id, attempt_id=attempt_id)
    validate_request(request); verify_code()
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='disco-') as work:
        work = Path(work); work.chmod(0o700)
        if os.geteuid() == 0: os.chown(work, 65534, 65534)
        (work / 'request.json').write_text(json.dumps(request)); (work / 'request.json').chmod(0o644)
        supervised([sys.executable, str(HERE / 'child.py'), '--request', str(work / 'request.json'), '--output', str(work)], work, deadline_at)
        supervised([sys.executable, str(HERE / 'safety.py'), '--image', str(work / 'image.png'), '--root', str(MODELS / 'safety'),
                    '--lock', str(HERE / 'safety-lock.json'), '--output', str(work / 'review.json'), '--deadline-at', str(deadline_at)], work, deadline_at)
        receipt = json.loads((work / 'receipt.json').read_text()); review = json.loads((work / 'review.json').read_text())
        png = (work / 'image.png').read_bytes()
        digest = hashlib.sha256(png).hexdigest()
        if receipt['output_sha256'] != digest or review['output_sha256'] != digest or receipt['output_bytes'] != len(png) or review['policy_allowed'] is not True:
            raise ValueError('Generation/review output mismatch')
        if time.time() >= deadline_at:
            raise TimeoutError('Deadline exceeded before publication')
        receipt.update(review)
        receipt.update({'historical_safety_flag': None, 'output_review': review['output_review'],
                        'modal_image_id': os.environ.get('MODAL_IMAGE_ID'),
                        'total_function_seconds': time.monotonic() - started,
                        'retention_expires_at': time.time() + 86400})
        # Shared results volume / owner API holds access control and 24h purge.
        destination = Path('/results') / attempt_id
        destination.mkdir(parents=False, exist_ok=False)
        try:
            (destination / 'image.png').write_bytes(png)
            (destination / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
            volume.commit()
        except BaseException:
            for name in ('image.png', 'receipt.json'): (destination / name).unlink(missing_ok=True)
            destination.rmdir()
            raise
    return {'attempt_id': attempt_id}
