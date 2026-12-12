"""Callable private StyleGAN worker. Import/build does not enable public serving."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import modal
from .image import worker_image as image, BASE_IMAGE, LEGACY_PYTHON
from .runner import PRESET_ID, validate_request
from .domain_controls import PRESETS as DOMAIN_PRESETS, POLICY_VERSION as DOMAIN_POLICY
from .controls import PRESET_ID as CONTROLS_PRESET_ID, POLICY_VERSION as CONTROLS_POLICY_VERSION

if not getattr(modal, "_oldmodels_shim", False):
    app = modal.App('oldmodels-stylegan-runtime')
    results = modal.Volume.from_name('oldmodels-stylegan-results', create_if_missing=True)
else:
    app = results = None


def expected_policy_for(preset_id):
    """The serving policy each preset publishes under.

    A separate function because the receipt is rejected without it
    (stylegan-output.mjs:32 requires one of these three), so the Kubernetes
    entrypoint has to supply the same value this function would have derived.
    """
    if preset_id in DOMAIN_PRESETS:
        return DOMAIN_POLICY
    return CONTROLS_POLICY_VERSION if preset_id == CONTROLS_PRESET_ID else 'stylegan-seed-only-v1'


def run_to_volume(seed, deadline_at, run_id, attempt_id, preset_id, volume, policy_version=None, parameters=None):
    expected_policy = expected_policy_for(preset_id)
    if policy_version not in (None, expected_policy):
        raise ValueError('Unknown serving policy')
    request = {'seed': seed, 'deadline_at': deadline_at, 'run_id': run_id,
               'attempt_id': attempt_id, 'preset_id': preset_id}
    if parameters is not None:
        request['parameters'] = parameters
    validate_request(request)
    work = Path(tempfile.mkdtemp(prefix='stylegan-'))
    try:
        # Drop subprocess privileges and pass only runtime necessities, never the
        # Modal control process's credential-bearing environment. Both the chown
        # and the setuid are conditional because the Kubernetes pod already runs
        # as 65534 with no capabilities, where they would fail with EPERM and
        # where there is nothing left to drop. Same guard as disco/runtime.py:34.
        privileged = os.geteuid() == 0
        # Passed through rather than as explicit Nones: subprocess only gained
        # user/group in Python 3.9, and the TF1 container this runs in ships
        # 3.8. Same shape as vqgan_clip/supervisor.py:28-32.
        drop = {'user': 65534, 'group': 65534} if privileged else {}
        if privileged:
            os.chown(str(work), 65534, 65534)
        request_file = work / 'request.json'
        request_file.write_text(json.dumps(request))
        request_file.chmod(0o644)
        environment = {key: os.environ[key] for key in [
            'PATH', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES', 'NVIDIA_VISIBLE_DEVICES',
            'NVIDIA_DRIVER_CAPABILITIES', 'LANG',
        ] if key in os.environ}
        environment.update({'HOME': str(work), 'TMPDIR': str(work), 'PYTHONNOUSERSITE': '1', 'TF_CPP_MIN_LOG_LEVEL': '2'})
        outcome = subprocess.run([LEGACY_PYTHON, '/opt/stylegan-worker/runner.py', str(request_file), str(work / 'output')],
            cwd=str(work), env=environment, **drop,
            timeout=min(150, max(1, deadline_at - time.time())),
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        if outcome.returncode:
            raise RuntimeError('StyleGAN subprocess failed; no output was published')
        if time.time() >= deadline_at:
            raise TimeoutError('Attempt deadline passed')
        output = work / 'output'
        receipt = json.loads((output / 'receipt.json').read_text())
        # The base image is not the same on both providers, and the receipt has to
        # say which one actually produced the image rather than repeat a literal.
        receipt.update({'container_digest': None,
                        'base_image_digest': os.environ.get('OLD_MODELS_BASE_IMAGE_DIGEST') or BASE_IMAGE.split('@')[1],
                        'modal_image_id': os.environ.get('OLD_MODELS_IMAGE_ID') or os.environ['MODAL_IMAGE_ID']})
        if policy_version is not None:
            receipt.update({'policy_version': policy_version, 'policy_allowed': True})
        destination = Path('/results') / attempt_id
        destination.mkdir(exist_ok=False)
        shutil.copyfile(str(output / 'image.png'), str(destination / 'image.png'))
        (destination / 'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
        return {'attempt_id': attempt_id}
    finally:
        shutil.rmtree(str(work), ignore_errors=True)


# The hosted entry points. Guarded because their decorators build Modal
# images and volumes at import time, and because none of them is reachable on
# Kubernetes, which calls run_to_volume directly.
if not getattr(modal, "_oldmodels_shim", False):
    @app.function(image=image, gpu='T4', cpu=1, memory=16384, max_containers=1,
                  min_containers=0, buffer_containers=0, scaledown_window=2,
                  timeout=180, startup_timeout=120, retries=0, single_use_containers=True,
                  block_network=True, volumes={'/results': results})
    def generate(seed: int, deadline_at: float, run_id: str, attempt_id: str, preset_id: str = PRESET_ID):
        return run_to_volume(seed, deadline_at, run_id, attempt_id, preset_id, results)


    @app.function(image=modal.Image.debian_slim(python_version='3.10'), cpu=0.25, memory=512,
                  timeout=30, retries=0, max_containers=1, volumes={'/results': results})
    def read_private_result(attempt_id: str):
        from .runner import valid_id
        if not valid_id(attempt_id):
            raise ValueError('Invalid attempt')
        results.reload()
        target = Path('/results') / attempt_id
        png = target / 'image.png'
        if png.stat().st_size > 6 * 1024 * 1024 or time.time() - png.stat().st_mtime > 86400:
            raise ValueError('Result expired or oversized')
        return png.read_bytes(), json.loads((target / 'receipt.json').read_text())


    @app.local_entrypoint()
    def main():
        # ONE explicit private run. This command has no application-level retry.
        import uuid
        attempt_id = 'attempt-stylegan-' + uuid.uuid4().hex
        run_id = 'run-stylegan-' + uuid.uuid4().hex
        outcome = generate.remote(seed=5, deadline_at=time.time() + 300, run_id=run_id, attempt_id=attempt_id)
        png, receipt = read_private_result.remote(outcome['attempt_id'])
        target = Path(__file__).parent / 'evidence'
        target.mkdir(exist_ok=True)
        (target / 'seed-5.png').write_bytes(png)
        (target / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
        print(json.dumps({'attempt_id': attempt_id, 'output_sha256': receipt['output_sha256'],
                          'output_bytes': len(png), 'total_function_seconds': receipt['total_function_seconds']}))
