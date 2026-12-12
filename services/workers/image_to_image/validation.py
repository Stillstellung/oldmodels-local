import base64
import hashlib
import io
import json
import math
from pathlib import Path
import re
import time

HERE = Path(__file__).resolve().parent
PROFILES_PATH = Path('/opt/image-to-image/profiles.json') if Path('/opt/image-to-image/profiles.json').exists() else HERE.parents[2] / 'config/image-to-image.json'
PROFILES = json.loads(PROFILES_PATH.read_text())


def profile_for(model_id, parameters):
    if not isinstance(parameters, dict):
        raise ValueError('Invalid image parameters')
    for profile in PROFILES:
        if profile['model_id'] != model_id:
            continue
        expected = dict(profile['parameters'])
        if 'denoising_strength' in expected:
            strength = parameters.get('denoising_strength')
            if type(strength) not in (float, int) or not math.isfinite(strength) or not .3 <= strength <= .9:
                continue
            expected['denoising_strength'] = strength
            if model_id == 'disco-diffusion':
                expected['skip_steps'] = 50 - math.floor(50 * strength + 0.5)
        if set(parameters) == set(expected) and all(parameters[key] == value and
            (type(parameters[key]) in (int, float) if type(value) in (int, float) else type(parameters[key]) is type(value))
            for key, value in expected.items()):
            return profile
    raise ValueError('Unsupported image parameters')


def validate_request(request):
    fields = {'model_id', 'parameters', 'prompt', 'seed', 'deadline_at', 'run_id', 'attempt_id', 'source_sha256'}
    if not isinstance(request, dict) or set(request) != fields:
        raise ValueError('Unexpected image request fields')
    profile = profile_for(request['model_id'], request['parameters'])
    if not isinstance(request['prompt'], str) or not request['prompt'].strip() or len(request['prompt']) > 500:
        raise ValueError('Invalid prompt')
    if type(request['seed']) is not int or not 0 <= request['seed'] <= 2**32 - 1:
        raise ValueError('Invalid seed')
    for key in ('run_id', 'attempt_id'):
        if not isinstance(request[key], str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', request[key]):
            raise ValueError('Invalid identity')
    deadline = request['deadline_at']
    maximum = 420 if request['model_id'] in ('sdxl', 'sd-1-4') else 300
    if type(deadline) not in (int, float) or not math.isfinite(deadline) or not 0 < deadline - time.time() <= maximum:
        raise ValueError('Invalid deadline')
    if not isinstance(request['source_sha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', request['source_sha256']):
        raise ValueError('Invalid source digest')
    return profile


def validate_source(data, digest, size):
    from PIL import Image
    limit = (4 if size == 1024 else 1) * 1024 * 1024
    if not isinstance(data, bytes) or not 0 < len(data) <= limit or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('Source bytes do not match the admitted image')
    with Image.open(io.BytesIO(data)) as image:
        if image.format != 'PNG' or image.size != (size, size) or image.mode != 'RGB' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError('Invalid normalized source')
        image.load()
        return image.copy()
