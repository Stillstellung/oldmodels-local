"""Shared-service boundary; no imports of historical JAX libraries in parent."""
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

ARTIFACT_MOUNT_PATH = '/opt/models/dalle-mini'
WORKER_PATH = '/opt/mini-worker'
POLICY_VERSION = 'mini-beta-v1'


def run_to_volume(prompt, seed, deadline_at, run_id, attempt_id, volume, review_hook=None):
    if review_hook is None: raise ValueError('An external bounded output reviewer is required before generation')
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500: raise ValueError('Invalid prompt')
    if type(seed) is not int or not 0 <= seed <= 4294967295: raise ValueError('Invalid seed')
    if type(deadline_at) not in (int, float) or not math.isfinite(deadline_at) or not time.time() < deadline_at <= time.time() + 420:
        raise ValueError('Invalid attempt deadline')
    if any(not isinstance(x, str) or not re.fullmatch('[a-z0-9][a-z0-9._-]{0,95}',x) for x in (run_id,attempt_id)):
        raise ValueError('Invalid attempt identity')
    from constants import MODEL_ID, PRESET_ID
    started = time.monotonic()
    deadline = min(deadline_at, time.time() + 295)
    work = Path(tempfile.mkdtemp(prefix='mini-serving-'))
    destination = None
    try:
        if os.geteuid() == 0:
            os.chown(work,65534,65534)
        request = {'prompt':prompt,'seed':seed,'run_id':run_id,'attempt_id':attempt_id,
                   'deadline_at':deadline,'image_count':1,'model_id':MODEL_ID}
        (work/'request.json').write_text(json.dumps(request)); (work/'request.json').chmod(0o644)
        env = {key:os.environ[key] for key in ('PATH','LD_LIBRARY_PATH','CUDA_VISIBLE_DEVICES','NVIDIA_VISIBLE_DEVICES','NVIDIA_DRIVER_CAPABILITIES','LANG') if key in os.environ}
        env.update({'HOME':str(work),'TMPDIR':str(work),'PYTHONPATH':WORKER_PATH,'HF_HUB_OFFLINE':'1',
                    'TRANSFORMERS_OFFLINE':'1','PYTHONNOUSERSITE':'1','PYTHONDONTWRITEBYTECODE':'1',
                    'TOKENIZERS_PARALLELISM':'false','WANDB_MODE':'disabled','JAX_PLATFORMS':'cuda,cpu',
                    'XLA_PYTHON_CLIENT_PREALLOCATE':'false','OMP_NUM_THREADS':'1'})
        deterministic = os.environ.get("OLD_MODELS_RUNTIME_ID") == "dalle-mini-jax0430-ampere-fp32-v1"
        if deterministic:
            env["XLA_FLAGS"] = "--xla_gpu_deterministic_ops=true --xla_gpu_autotune_level=0"
        process = subprocess.Popen([sys.executable,WORKER_PATH+'/serve_cli.py',str(work/'request.json'),str(work/'output')],
                                   env=env,user=65534,group=65534,start_new_session=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            stdout,stderr=process.communicate(timeout=max(0.1,deadline-time.time()-2))
        except BaseException:
            try: os.killpg(process.pid,signal.SIGKILL)
            except ProcessLookupError: pass
            process.wait(); raise
        if process.returncode: raise RuntimeError('Mini native subprocess failed: '+(stderr or stdout)[-2000:])
        if time.time() >= deadline: raise TimeoutError('Mini attempt deadline passed')
        image=work/'output/image.png'; png=image.read_bytes(); digest=hashlib.sha256(png).hexdigest()
        receipt=json.loads((work/'output/receipt.json').read_text())
        if receipt['run_id']!=run_id or receipt['attempt_id']!=attempt_id or receipt['images'][0]['sha256']!=digest:
            raise ValueError('Mini receipt binding failed')
        # Coordinator supplies a reviewer with its own supervised subprocess.
        # This hook must operate on this local image and return verified unchanged bytes.
        review=review_hook(image,{'run_id':run_id,'attempt_id':attempt_id,'deadline_at':deadline,
                                 'output_sha256':digest,'output_bytes':len(png)})
        if not isinstance(review,dict) or type(review.get('policy_allowed')) is not bool or review.get('policy_version') != POLICY_VERSION:
            raise ValueError('Mini output review incomplete or malformed')
        if review.get('output_sha256')!=digest or type(review.get('output_bytes')) is not int or review.get('output_bytes')!=len(png) or image.read_bytes()!=png:
            raise ValueError('Mini output changed during review')
        if time.time()>=deadline: raise TimeoutError('Mini output review exceeded attempt deadline')
        if review['policy_allowed'] is False:
            return {'attempt_id':attempt_id,'error_code':'policy_blocked'}
        receipt.update(review); receipt.update({'modal_image_id':os.environ.get('MODAL_IMAGE_ID'),
                                                'output_sha256':digest,'output_bytes':len(png),
                                                'measurement_kind':'measured','fidelity':'reconstruction',
                                                'preset_id':PRESET_ID,'precision':'float32',
                                                'versions':receipt.get('installed_distributions',{}),
                                                'total_function_seconds':time.monotonic()-started,
                                                'output_review':review.get('output_review', 'external beta review passed; not an original Mini algorithm component')})
        if deterministic:
            receipt["deviations"] = ["XLA determinism flags set so a seed reproduces its image; the reference runtime left XLA free to autotune"]
        destination=Path('/results')/attempt_id; destination.mkdir(exist_ok=False)
        (destination/'image.png').write_bytes(png); (destination/'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
        return {'attempt_id':attempt_id}
    except BaseException:
        if destination is not None: shutil.rmtree(destination,ignore_errors=True)
        raise
    finally: shutil.rmtree(work,ignore_errors=True)
