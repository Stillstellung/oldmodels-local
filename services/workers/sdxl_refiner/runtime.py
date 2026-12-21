"""Original SDXL 1.0 base and refiner in an offline ensemble of denoisers."""
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

if __package__:
    from ..sdxl import runtime as base_runtime
else:
    import base_runtime

ROOT = Path('/opt/sdxl-refiner')
PARAMETERS = {'model_id': 'sdxl', 'width': 1024, 'height': 1024, 'image_count': 1,
              'steps': 40, 'guidance_scale': 7.5, 'sampler': 'euler',
              'refiner': True, 'denoising_split': 0.8}


def validate_parameters(value):
    if not isinstance(value, dict) or set(value) != set(PARAMETERS):
        raise ValueError('Invalid SDXL parameters')
    for key, expected in PARAMETERS.items():
        actual = value[key]
        if type(expected) in (int, float):
            if type(actual) not in (int, float) or not math.isfinite(actual) or actual != expected:
                raise ValueError('Invalid fixed SDXL parameter')
        elif actual != expected or type(actual) is not type(expected):
            raise ValueError('Invalid fixed SDXL parameter')
    return dict(value)


def validate_input(prompt, seed, deadline_at, run_id, attempt_id, parameters):
    validate_parameters(parameters)
    base_runtime.validate_input(prompt, seed, deadline_at, run_id, attempt_id, base_runtime.PARAMETERS)


def verify_bundle():
    base_runtime.verify_bundle()
    return base_runtime.verify_bundle(ROOT)


def infer(request_path, work):
    import importlib.metadata
    import torch
    from diffusers import EulerDiscreteScheduler, StableDiffusionXLPipeline, StableDiffusionXLImg2ImgPipeline

    started = time.monotonic()
    request = json.loads(Path(request_path).read_text())
    parameters = validate_parameters(request['parameters'])
    checked = base_runtime.tokenize(request['prompt'])
    if not checked['policy_allowed'] or any(count > 77 for count in checked['token_counts']):
        raise ValueError('Prompt exceeds a pinned SDXL tokenizer limit')
    lock = json.loads((base_runtime.ROOT / 'artifact-lock.json').read_text())
    refiner_lock = json.loads((ROOT / 'artifact-lock.json').read_text())
    pipe = StableDiffusionXLPipeline.from_single_file(
        str(base_runtime.ROOT / 'model' / lock['checkpoint']), config=str(base_runtime.ROOT / 'model'),
        local_files_only=True, torch_dtype=torch.float16, add_watermarker=False)
    pipe.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config)
    base_runtime.place(pipe, torch)
    refiner = StableDiffusionXLImg2ImgPipeline.from_single_file(
        str(ROOT / 'model' / refiner_lock['checkpoint']), config=str(ROOT / 'model'),
        local_files_only=True, torch_dtype=torch.float16, add_watermarker=False)
    refiner.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config)
    base_runtime.place(refiner, torch)
    load_seconds = time.monotonic() - started
    inference_started = time.monotonic()
    with torch.inference_mode():
        generator = torch.Generator(device='cuda').manual_seed(request['seed'])
        latent = pipe(prompt=request['prompt'], negative_prompt='', width=1024, height=1024,
                      num_inference_steps=40, guidance_scale=7.5, denoising_end=0.8,
                      output_type='latent', generator=generator).images
        picture = refiner(prompt=request['prompt'], negative_prompt='', image=latent,
                          num_inference_steps=40, guidance_scale=7.5, denoising_start=0.8,
                          generator=generator).images[0]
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
               'artifact_lock_sha256': hashlib.sha256((base_runtime.ROOT / 'artifact-lock.json').read_bytes()).hexdigest(),
               'base_runtime_source_sha256': hashlib.sha256(Path(base_runtime.__file__).read_bytes()).hexdigest(),
               'refiner_weights_revision': refiner_lock['revision'],
               'refiner_checkpoint_sha256': next(entry['sha256'] for entry in refiner_lock['files'] if entry['path'] == refiner_lock['checkpoint']),
               'refiner_artifact_lock_sha256': hashlib.sha256((ROOT / 'artifact-lock.json').read_bytes()).hexdigest(),
               'runtime_source_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
               'output_sha256': hashlib.sha256(data).hexdigest(), 'output_bytes': len(data),
               'width': 1024, 'height': 1024, 'parameters': parameters,
               'precision': 'fp16; original VAE upcast to fp32', 'gpu': torch.cuda.get_device_name(0),
               'versions': {name: importlib.metadata.version(name) for name in ('torch', 'diffusers', 'transformers', 'safetensors')},
               'scheduler': 'EulerDiscreteScheduler', 'refiner': True, 'denoising_split': 0.8, 'watermarker': False,
               'safety_check': 'not performed; input validation only',
               'timings': {'load_seconds': load_seconds, 'inference_seconds': inference_seconds}}
    (Path(work) / 'receipt.json').write_text(json.dumps(receipt))


def run_to_volume(prompt, seed, deadline_at, run_id, attempt_id, volume, parameters=None):
    started = time.monotonic()
    parameters = dict(PARAMETERS) if parameters is None else parameters
    validate_input(prompt, seed, deadline_at, run_id, attempt_id, parameters)
    with tempfile.TemporaryDirectory(prefix='sdxl-refiner-') as work:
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
