"""Credential-free supervised historical inference plus separate beta review."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ARTIFACT_VOLUME_NAME = 'oldmodels-laion400m-artifacts'
ARTIFACT_MOUNT_PATH = '/opt/models/laion400m'
CHECKPOINT_SHA256 = '7c95fc34febdbf15fea1481a87db43c935ecadeb1e300dd6bc3de3f5f663e298'
POLICY_VERSION = 'laion-beta-v1'
PRESET_ID = 'ddim-256-50-cfg5-v1'
BERT_REV = '86b5e0934494bd15c9632b12f734a8a67f723594'
WORKER = '/opt/worker'
SOURCE_ROOT = '/opt/sources'
RESULT_MOUNT_PATH = '/results'


def validate_request(prompt, seed, deadline_at, run_id, attempt_id):
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
        raise ValueError('Invalid prompt')
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('Invalid seed')
    if type(deadline_at) not in (int, float) or not math.isfinite(deadline_at) or not time.time() < deadline_at <= time.time() + 420:
        raise ValueError('Invalid or expired absolute deadline')
    if any(not isinstance(x, str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', x) for x in (run_id, attempt_id)):
        raise ValueError('Invalid result identifier')


def child_environment(work, review=False):
    environment = {key: os.environ[key] for key in (
        'PATH', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES', 'NVIDIA_VISIBLE_DEVICES',
        'NVIDIA_DRIVER_CAPABILITIES', 'LANG') if key in os.environ}
    environment.update({'HOME': str(work), 'TMPDIR': str(work), 'PYTHONNOUSERSITE': '1',
                        'PYTHONDONTWRITEBYTECODE': '1', 'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1',
                        'TOKENIZERS_PARALLELISM': 'false', 'OMP_NUM_THREADS': '1',
                        'PYTHONPATH': WORKER + ':' + ':'.join(SOURCE_ROOT + '/' + name for name in
                            ('latent-diffusion', 'taming-transformers', 'openai-clip')),
                        'GIT_CONFIG_COUNT': '3'})
    for index, name in enumerate(('latent-diffusion', 'taming-transformers', 'openai-clip')):
        environment[f'GIT_CONFIG_KEY_{index}'] = 'safe.directory'
        environment[f'GIT_CONFIG_VALUE_{index}'] = SOURCE_ROOT + '/' + name
    if review:
        environment['CUDA_VISIBLE_DEVICES'] = ''
        environment['NVIDIA_VISIBLE_DEVICES'] = 'none'
    return environment


def supervised(command, work, deadline_at, review=False):
    remaining = min(120 if review else 290, deadline_at - time.time() - 2)
    if remaining <= 0:
        raise TimeoutError('Attempt deadline passed')
    process = subprocess.Popen(command, cwd=str(work), env=child_environment(work, review),
                               user=65534, group=65534, start_new_session=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        code = process.wait(timeout=remaining)
    except BaseException:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        raise
    if code:
        stage = 'Output review' if review else 'Historical generation'
        reason = 'policy rejection' if review and code == 65 else 'subprocess failure'
        raise RuntimeError(f'{stage}: {reason}; exit_status={code}')
    if time.time() >= deadline_at:
        raise TimeoutError('Attempt deadline passed')


def review_file(image, work, deadline_at):
    target = Path(work) / 'review.json'
    supervised([sys.executable, WORKER + '/safety.py', '--image', str(image),
                '--root', ARTIFACT_MOUNT_PATH + '/safety', '--lock', WORKER + '/safety-lock.json',
                '--output', str(target), '--deadline-at', str(deadline_at)], work, deadline_at, review=True)
    result = json.loads(target.read_text())
    if result.get('policy_allowed') is not True or result.get('policy_version') != POLICY_VERSION:
        raise RuntimeError('Missing passed output review')
    return result


def run_to_volume(prompt, seed, deadline_at, run_id, attempt_id, volume):
    validate_request(prompt, seed, deadline_at, run_id, attempt_id)
    started = time.monotonic()
    work = Path(tempfile.mkdtemp(prefix='laion400m-'))
    try:
        if os.geteuid() == 0:
            os.chown(work, 65534, 65534)
        output = work / 'output'
        timeout = max(1, min(290, int(deadline_at - time.time() - 2)))
        # Direct child mode has one outer process-group supervisor, avoiding orphaned grandchildren.
        supervised([sys.executable, WORKER + '/run.py', '--child', '--root', ARTIFACT_MOUNT_PATH,
                    '--source-root', SOURCE_ROOT, '--output', str(output), '--accepted-sha256', CHECKPOINT_SHA256,
                    '--prompt', prompt, '--seed', str(seed), '--timeout', str(timeout)], work, deadline_at)
        png = (output / 'image.png').read_bytes()
        receipt = json.loads((output / 'receipt.json').read_text())
        digest = hashlib.sha256(png).hexdigest()
        if receipt.get('output_sha256') != digest or receipt.get('checkpoint_sha256') != CHECKPOINT_SHA256:
            raise RuntimeError('Generation receipt integrity mismatch')
        review = review_file(output / 'image.png', work, deadline_at)
        if review['output_sha256'] != digest or review['output_bytes'] != len(png):
            raise RuntimeError('Reviewed artifact differs from original')
        receipt.update(review)
        receipt.update({'run_id': run_id, 'attempt_id': attempt_id, 'container_digest': None,
                        'model_id': 'laion400m', 'preset_id': PRESET_ID, 'tokenizer_revision': BERT_REV,
                        'precision': 'float32', 'versions': receipt.get('installed_distributions', {}),
                        'modal_image_id': os.environ.get('MODAL_IMAGE_ID'),
                        'output_review': review.get('output_review', 'external beta review passed; not an original LAION algorithm component'),
                        'total_function_seconds': time.monotonic() - started})
        if time.time() >= deadline_at:
            raise TimeoutError('Attempt deadline passed before publication')
        destination = Path(RESULT_MOUNT_PATH) / attempt_id
        destination.mkdir(exist_ok=False)
        (destination / 'image.png').write_bytes(png)
        (destination / 'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
        return {'attempt_id': attempt_id}
    finally:
        shutil.rmtree(work, ignore_errors=True)
