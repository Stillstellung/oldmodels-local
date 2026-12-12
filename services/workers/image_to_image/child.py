"""Private native image initialization. All model artifacts are already staged."""
import hashlib
import importlib.util
import json
from pathlib import Path
import socket
import sys
import time
from validation import validate_request, validate_source
from manifest import digest


def load(name, path):
    sys.path.insert(0, str(Path(path).parent))
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def generate(work):
    work = Path(work)
    request = json.loads((work / 'request.json').read_text())
    profile = validate_request(request)
    source_bytes = (work / 'source.png').read_bytes()
    source = validate_source(source_bytes, request['source_sha256'], profile['source_size'])
    measured = digest(request['model_id'])
    original_connect = socket.socket.connect
    def offline(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6):
            raise RuntimeError('Network disabled during image inference')
        return original_connect(sock, address)
    socket.socket.connect = offline
    model = request['model_id']
    strength = request['parameters'].get('denoising_strength')
    simple = {key: request[key] for key in ('prompt', 'seed', 'deadline_at', 'run_id', 'attempt_id')}
    if model == 'sdxl':
        import sdxl
        sdxl.infer(work / 'request.json', work)
    elif model == 'sd-1-4':
        import sd14
        png, receipt = sd14.infer(request['prompt'], request['seed'], source, strength)
        (work / 'image.png').write_bytes(png)
        (work / 'receipt.json').write_text(json.dumps(receipt))
    elif model == 'laion400m':
        runner = load('laion_run', '/opt/worker/run.py')
        runner.infer('/opt/models/laion400m', '/opt/sources', work, '7c95fc34febdbf15fea1481a87db43c935ecadeb1e300dd6bc3de3f5f663e298',
                     request['prompt'], request['seed'], max(1, min(280, int(request['deadline_at'] - time.time()))),
                     source_image=source, strength=strength)
    elif model == 'disco-diffusion':
        runner = load('disco_child', '/opt/disco/child.py')
        runner.generate(simple, work, source_image=source, strength=strength)
    elif model == 'vqgan-clip':
        runner = load('vqgan_runtime', '/opt/vqgan-worker/runtime.py')
        import torch
        torch.set_num_threads(2)
        runner.run(simple, work, source_image=source)
        (work / 'output.png').rename(work / 'image.png')
    else:
        raise ValueError('Unsupported image model')
    receipt = json.loads((work / 'receipt.json').read_text())
    data = (work / 'image.png').read_bytes()
    from PIL import Image
    with Image.open(work / 'image.png') as output:
        if output.format != 'PNG' or output.size != (profile['parameters']['width'], profile['parameters']['height']):
            raise ValueError('Incomplete image output')
        output.verify()
    if time.time() >= request['deadline_at']:
        raise TimeoutError('Image inference expired')
    policies = {'sd-1-4': 'sd14-beta-v1', 'laion400m': 'laion-beta-v1', 'disco-diffusion': 'disco-beta-v1', 'vqgan-clip': 'vqgan-beta-v1'}
    receipt.update({'model_id': model, 'run_id': request['run_id'], 'attempt_id': request['attempt_id'],
        'preset_id': profile['preset_id'], 'source_image_sha256': hashlib.sha256(source_bytes).hexdigest(),
        'image_parameters': request['parameters'], 'image_runtime_sha256': measured,
        'output_sha256': hashlib.sha256(data).hexdigest(), 'output_bytes': len(data)})
    if model != 'sdxl':
        receipt.update({'policy_version': policies[model], 'policy_allowed': True,
            'safety_check': 'not performed; prompt admission only',
            'output_review': 'original PNG integrity only; no image content classifier',
            'review_pixels': 'original PNG retained without re-encoding', 'safety_revision': None,
            'safety_artifact_inventory': [], 'safety_versions': {}, 'safety_review_seconds': 0})
    if model == 'laion400m':
        receipt.update({'tokenizer_revision': '86b5e0934494bd15c9632b12f734a8a67f723594', 'precision': 'float32',
                        'versions': receipt['installed_distributions']})
    elif model == 'disco-diffusion':
        receipt['parameters'] = request['parameters']
        receipt['historical_safety_flag'] = None
    elif model == 'vqgan-clip':
        receipt['runtime_profile_id'] = profile['runtime_id']
    (work / 'receipt.json').write_text(json.dumps(receipt))


if __name__ == '__main__':
    generate(sys.argv[1])
