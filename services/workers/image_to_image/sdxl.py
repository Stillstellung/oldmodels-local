"""Image-to-image with the independently preserved original SDXL checkpoints."""
import hashlib
import json
from pathlib import Path
import sys
import time
sys.path.insert(0, '/opt/sdxl')
import runtime as base_runtime
ROOT = Path('/opt/sdxl-refiner')


def infer(request_path, work):
    import importlib.metadata
    import torch
    from diffusers import EulerDiscreteScheduler, StableDiffusionXLPipeline, StableDiffusionXLImg2ImgPipeline

    started = time.monotonic()
    request = json.loads(Path(request_path).read_text())
    from validation import profile_for
    parameters = request['parameters']
    profile_for('sdxl', parameters)
    refined = parameters.get('refiner') is True
    from PIL import Image
    source = Image.open(Path(work) / 'source.png').convert('RGB')
    checked = base_runtime.tokenize(request['prompt'])
    if not checked['policy_allowed'] or any(count > 77 for count in checked['token_counts']):
        raise ValueError('Prompt exceeds a pinned SDXL tokenizer limit')
    lock = json.loads((base_runtime.ROOT / 'artifact-lock.json').read_text())
    refiner_lock = json.loads((ROOT / 'artifact-lock.json').read_text()) if refined else None
    pipe = StableDiffusionXLImg2ImgPipeline.from_single_file(
        str(base_runtime.ROOT / 'model' / lock['checkpoint']), config=str(base_runtime.ROOT / 'model'),
        local_files_only=True, torch_dtype=torch.float16, add_watermarker=False)
    pipe.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config)
    pipe.to('cuda')
    if refined:
        refiner = StableDiffusionXLImg2ImgPipeline.from_single_file(
            str(ROOT / 'model' / refiner_lock['checkpoint']), config=str(ROOT / 'model'),
            local_files_only=True, torch_dtype=torch.float16, add_watermarker=False)
        refiner.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config)
        refiner.to('cuda')
    load_seconds = time.monotonic() - started
    inference_started = time.monotonic()
    with torch.inference_mode():
        generator = torch.Generator(device='cuda').manual_seed(request['seed'])
        options = dict(prompt=request['prompt'], negative_prompt='', image=source,
                       strength=parameters['denoising_strength'], num_inference_steps=parameters['steps'],
                       guidance_scale=7.5, generator=generator)
        if refined:
            latent = pipe(**options, denoising_end=0.8, output_type='latent').images
            picture = refiner(prompt=request['prompt'], negative_prompt='', image=latent,
                              num_inference_steps=40, guidance_scale=7.5, denoising_start=0.8,
                              generator=generator).images[0]
        else:
            picture = pipe(**options).images[0]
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
               'refiner_weights_revision': refiner_lock['revision'] if refined else None,
               'refiner_checkpoint_sha256': next(entry['sha256'] for entry in refiner_lock['files'] if entry['path'] == refiner_lock['checkpoint']) if refined else None,
               'refiner_artifact_lock_sha256': hashlib.sha256((ROOT / 'artifact-lock.json').read_bytes()).hexdigest() if refined else None,
               'runtime_source_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
               'output_sha256': hashlib.sha256(data).hexdigest(), 'output_bytes': len(data),
               'width': 1024, 'height': 1024, 'parameters': parameters,
               'precision': 'fp16; original VAE upcast to fp32', 'gpu': torch.cuda.get_device_name(0),
               'versions': {name: importlib.metadata.version(name) for name in ('torch', 'diffusers', 'transformers', 'safetensors')},
               'scheduler': 'EulerDiscreteScheduler', 'refiner': refined, 'denoising_split': 0.8 if refined else None, 'watermarker': False,
               'safety_check': 'not performed; input validation only',
               'timings': {'load_seconds': load_seconds, 'inference_seconds': inference_seconds}}
    (Path(work) / 'receipt.json').write_text(json.dumps(receipt))

