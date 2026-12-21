"""Original SDXL 1.0 weights in a bounded, offline Diffusers runtime."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path('/opt/sdxl')
PARAMETERS = {'model_id': 'sdxl', 'width': 1024, 'height': 1024, 'image_count': 1,
              'steps': 25, 'guidance_scale': 7.5, 'sampler': 'euler'}
REVISION = '462165984030d82259a11f4367a4eed129e94a7b'
POLICY_VERSION = 'sdxl-input-v1'


def validate_parameters(value):
    if not isinstance(value, dict) or set(value) != set(PARAMETERS):
        raise ValueError('Invalid SDXL parameters')
    for key, expected in PARAMETERS.items():
        actual = value[key]
        if isinstance(expected, (int, float)):
            if type(actual) not in (int, float) or not math.isfinite(actual) or actual != expected:
                raise ValueError('Invalid fixed SDXL parameter')
        elif actual != expected or type(actual) is not type(expected):
            raise ValueError('Invalid fixed SDXL parameter')
    return dict(value)


def validate_input(prompt, seed, deadline_at, run_id, attempt_id, parameters):
    validate_parameters(parameters)
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
        raise ValueError('Invalid prompt')
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('Invalid seed')
    if any(not isinstance(value, str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', value)
           for value in (run_id, attempt_id)):
        raise ValueError('Invalid identity')
    if type(deadline_at) not in (int, float) or not math.isfinite(deadline_at) or not time.time() < deadline_at <= time.time() + 420:
        raise TimeoutError('Invalid attempt deadline')


def tokenize(prompt, root=ROOT / 'model'):
    from transformers import CLIPTokenizer
    counts = [len(CLIPTokenizer.from_pretrained(root / name, local_files_only=True)(
        prompt, truncation=False, add_special_tokens=True)['input_ids']) for name in ('tokenizer', 'tokenizer_2')]
    return {'tokenizer_revision': REVISION, 'token_counts': counts,
            'token_count_including_special': max(counts), 'policy_version': POLICY_VERSION,
            'policy_allowed': isinstance(prompt, str) and bool(prompt.strip()) and len(prompt) <= 500}


def verify_bundle(root=ROOT):
    lock = json.loads((root / 'artifact-lock.json').read_text())
    for entry in lock['files']:
        path = root / 'model' / entry['path']
        sha = hashlib.sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b''):
                sha.update(chunk)
        if path.stat().st_size != entry['size'] or sha.hexdigest() != entry['sha256']:
            raise ValueError('SDXL archive integrity failure: ' + entry['path'])
    return lock


def place(pipe, torch):
    """Put a pipeline on the GPU, or on a card under 16 GiB, only the module
    that is running. The fp16 UNet and text encoders take about 7 GiB, and the
    original VAE decodes 1024px in fp32 on top of that, which an 8 GiB card
    cannot hold at once. Offloading moves modules, not arithmetic: every
    module still runs on the GPU in the same precision."""
    if torch.cuda.get_device_properties(0).total_memory < 16 * 2**30:
        pipe.enable_model_cpu_offload()
    else:
        pipe.to('cuda')


def infer(request_path, work):
    import importlib.metadata
    import torch
    from diffusers import EulerDiscreteScheduler, StableDiffusionXLPipeline

    started = time.monotonic()
    request = json.loads(Path(request_path).read_text())
    parameters = validate_parameters(request['parameters'])
    checked = tokenize(request['prompt'])
    if not checked['policy_allowed'] or any(count > 77 for count in checked['token_counts']):
        raise ValueError('Prompt exceeds a pinned SDXL tokenizer limit')
    lock = json.loads((ROOT / 'artifact-lock.json').read_text())
    pipe = StableDiffusionXLPipeline.from_single_file(
        str(ROOT / 'model' / lock['checkpoint']), config=str(ROOT / 'model'),
        local_files_only=True, torch_dtype=torch.float16, add_watermarker=False)
    pipe.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config)
    place(pipe, torch)
    load_seconds = time.monotonic() - started
    inference_started = time.monotonic()
    with torch.inference_mode():
        picture = pipe(prompt=request['prompt'], negative_prompt='', width=1024, height=1024,
                       num_inference_steps=25, guidance_scale=7.5,
                       generator=torch.Generator(device='cuda').manual_seed(request['seed'])).images[0]
    inference_seconds = time.monotonic() - inference_started
    target = Path(work) / 'image.png'
    picture.convert('RGB').save(target, format='PNG')
    data = target.read_bytes()
    if len(data) > 4 * 1024 * 1024:
        raise ValueError('Output exceeds archive profile')
    checkpoint = next(entry for entry in lock['files'] if entry['path'] == lock['checkpoint'])
    receipt = {**request, **checked, 'model_id': 'sdxl', 'measurement_kind': 'measured',
               'fidelity': 'reconstruction', 'weights_revision': lock['revision'],
               'checkpoint_sha256': checkpoint['sha256'],
               'artifact_lock_sha256': hashlib.sha256((ROOT / 'artifact-lock.json').read_bytes()).hexdigest(),
               'runtime_source_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
               'output_sha256': hashlib.sha256(data).hexdigest(), 'output_bytes': len(data),
               'width': 1024, 'height': 1024, 'parameters': parameters,
               'precision': 'fp16; original VAE upcast to fp32', 'gpu': torch.cuda.get_device_name(0),
               'versions': {name: importlib.metadata.version(name) for name in ('torch', 'diffusers', 'transformers', 'safetensors')},
               'scheduler': 'EulerDiscreteScheduler', 'refiner': False, 'watermarker': False,
               'safety_check': 'not performed; input validation only',
               'timings': {'load_seconds': load_seconds, 'inference_seconds': inference_seconds}}
    (Path(work) / 'receipt.json').write_text(json.dumps(receipt))


def run_to_volume(prompt, seed, deadline_at, run_id, attempt_id, volume, parameters=None):
    started = time.monotonic()
    parameters = dict(PARAMETERS) if parameters is None else parameters
    validate_input(prompt, seed, deadline_at, run_id, attempt_id, parameters)
    with tempfile.TemporaryDirectory(prefix='sdxl-') as work:
        request = Path(work) / 'request.json'
        request.write_text(json.dumps({'prompt': prompt, 'seed': seed, 'parameters': parameters}))
        remaining = min(360, deadline_at - time.time() - 3)
        if remaining <= 0:
            raise TimeoutError('Deadline passed')
        subprocess.run([sys.executable, str(ROOT / 'runtime.py'), str(request), work],
                       check=True, timeout=remaining)
        if time.time() >= deadline_at:
            raise TimeoutError('Deadline passed')
        receipt = json.loads((Path(work) / 'receipt.json').read_text())
        receipt.update({'run_id': run_id, 'attempt_id': attempt_id,
                        'modal_image_id': os.environ['MODAL_IMAGE_ID'], 'container_digest': None,
                        'total_function_seconds': time.monotonic() - started, 'network_blocked': True})
        destination = Path('/results') / attempt_id
        destination.mkdir(exist_ok=False)
        try:
            shutil.copyfile(Path(work) / 'image.png', destination / 'image.png')
            (destination / 'receipt.json').write_text(json.dumps(receipt))
            if time.time() >= deadline_at:
                raise TimeoutError('Deadline passed before publication')
            volume.commit()
        except Exception:
            shutil.rmtree(destination)
            volume.commit()
            raise
    return {'attempt_id': attempt_id}


if __name__ == '__main__':
    infer(sys.argv[1], sys.argv[2])
