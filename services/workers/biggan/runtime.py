"""Offline CPU inference for the locked BigGAN-deep-512 generator."""
from functools import lru_cache
import hashlib
import io
import json
import math
import os
from pathlib import Path
import platform
import time
import numpy as np
import PIL
from PIL import Image
import scipy
from scipy.stats import truncnorm
import torch
from .config import BigGANConfig
from .model import BigGAN

ROOT = Path(__file__).resolve().parent
LOCK_BYTES = (ROOT / 'artifact-lock.json').read_bytes()
LOCK = json.loads(LOCK_BYTES)


def validate(seed, class_id, truncation, deadline_at, secondary_class_id=None, class_mix=None, tertiary_class_id=None, tertiary_class_mix=None):
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('BigGAN requires a uint32 seed')
    if type(class_id) is not int or not 0 <= class_id <= 999:
        raise ValueError('BigGAN class_id must be an integer from 0 to 999')
    if type(truncation) not in (int,float) or not math.isfinite(truncation) or not .1 <= truncation <= 1:
        raise ValueError('BigGAN truncation must be from 0.1 to 1')
    if (secondary_class_id is None) != (class_mix is None):
        raise ValueError('Both secondary class and blend weight are required')
    if secondary_class_id is not None:
        if type(secondary_class_id) is not int or not 0 <= secondary_class_id <= 999:
            raise ValueError('Invalid secondary BigGAN class')
        if type(class_mix) not in (int,float) or not math.isfinite(class_mix) or not 0 <= class_mix <= 1:
            raise ValueError('Invalid BigGAN class blend weight')
    if (tertiary_class_id is None) != (tertiary_class_mix is None):
        raise ValueError('Both tertiary class and blend weight are required')
    if tertiary_class_id is not None:
        if secondary_class_id is None:
            raise ValueError('Tertiary BigGAN class requires secondary class controls')
        if type(tertiary_class_id) is not int or not 0 <= tertiary_class_id <= 999:
            raise ValueError('Invalid tertiary BigGAN class')
        if type(tertiary_class_mix) not in (int,float) or not math.isfinite(tertiary_class_mix) or not 0 <= tertiary_class_mix <= 1:
            raise ValueError('Invalid tertiary BigGAN blend weight')
    if type(deadline_at) not in (int,float) or not math.isfinite(deadline_at) or time.time() >= deadline_at:
        raise TimeoutError('BigGAN generation deadline exceeded')


def _verified(path, expected):
    data = Path(path).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('BigGAN artifact checksum mismatch: '+Path(path).name)
    return data


@lru_cache(maxsize=1)
def _load(weights_path, config_path):
    data = _verified(weights_path,LOCK['source_sha256'])
    config = json.loads(_verified(config_path,LOCK['config_sha256']))
    torch.set_num_threads(2)
    # Seed initialization without changing process-wide RNG state; loaded tensors replace it.
    with torch.random.fork_rng(devices=[]):
        torch.manual_seed(0)
        model = BigGAN(BigGANConfig.from_dict(config))
    state = torch.load(io.BytesIO(data),map_location='cpu',weights_only=True)
    model.load_state_dict(state,strict=True)
    model.eval().requires_grad_(False)
    return model


def synthesize(seed, class_id, truncation, deadline_at, weights_path=None, config_path=None, secondary_class_id=None, class_mix=None, tertiary_class_id=None, tertiary_class_mix=None):
    validate(seed,class_id,truncation,deadline_at,secondary_class_id,class_mix,tertiary_class_id,tertiary_class_mix)
    started = time.perf_counter()
    model = _load(str(weights_path or os.environ.get('BIGGAN_WEIGHTS_PATH','/models/biggan/pytorch_model.bin')),
                  str(config_path or os.environ.get('BIGGAN_CONFIG_PATH','/models/biggan/config.json')))
    loaded = time.perf_counter()
    validate(seed,class_id,truncation,deadline_at,secondary_class_id,class_mix,tertiary_class_id,tertiary_class_mix)
    # Match the converter publisher's SciPy truncated-normal input convention.
    noise = (truncnorm.rvs(-2,2,size=(1,128),random_state=np.random.RandomState(seed)).astype(np.float32)*truncation)
    label = torch.zeros((1,1000),dtype=torch.float32)
    if secondary_class_id is None or secondary_class_id == class_id:
        label[0,class_id]=1
    else:
        label[0,class_id]=1-class_mix
        label[0,secondary_class_id]+=class_mix
    if tertiary_class_id is not None:
        label *= 1-tertiary_class_mix
        label[0,tertiary_class_id] += tertiary_class_mix
    def deadline_check(module,inputs):
        if time.time() >= deadline_at:
            raise TimeoutError('BigGAN generation deadline exceeded')
    hooks = [layer.register_forward_pre_hook(deadline_check) for layer in model.generator.layers]
    try:
        with torch.inference_mode():
            pixels = model(torch.from_numpy(noise),label,float(truncation))
    finally:
        for hook in hooks:hook.remove()
    if pixels.shape != (1,3,512,512) or not torch.isfinite(pixels).all():
        raise ValueError('Invalid BigGAN output')
    if time.time() >= deadline_at:raise TimeoutError('BigGAN generation deadline exceeded')
    rgb=pixels[0].permute(1,2,0).mul(127.5).add(127.5).clamp(0,255).round().byte().numpy()
    output=io.BytesIO();Image.fromarray(rgb).save(output,format='PNG');png=output.getvalue()
    receipt={'model_id':'biggan','accession_id':'biggan-deep-imagenet-512','preset_id':'biggan-deep-512-v1',
        'seed':seed,'parameters':{'model_id':'biggan','width':512,'height':512,'image_count':1,'class_id':class_id,'truncation':float(truncation)},
        'measurement_kind':'measured','policy_version':'biggan-imagenet-v1','policy_allowed':True,
        'policy_note':'Fixed ImageNet class-conditional generator; no content classifier applied.',
        'source_checkpoint_sha256':LOCK['source_sha256'],'checkpoint_sha256':LOCK['source_sha256'],'weights_sha256':LOCK['source_sha256'],
        'checkpoint_bytes':LOCK['source_bytes'],'source_revision':LOCK['source_commit'],
        'code_revision':'biggan-deep-512-torch-v1','artifact_lock_sha256':hashlib.sha256(LOCK_BYTES).hexdigest(),
        'runtime_sha256':hashlib.sha256((ROOT/'runtime.py').read_bytes()).hexdigest(),
        'architecture':'biggan-deep-512','latent_size':128,'noise_distribution':'truncated-normal-2-sigma-scaled',
        'device':'CPU','precision':'float32','fidelity':'reconstruction','load_seconds':loaded-started,'inference_seconds':time.perf_counter()-loaded,
        'versions':{'python':platform.python_version(),'torch':torch.__version__,'numpy':np.__version__,'scipy':scipy.__version__,'pillow':PIL.__version__},
        'output_sha256':hashlib.sha256(png).hexdigest(),'output_bytes':len(png)}
    if secondary_class_id is not None:
        receipt['parameters'].update(secondary_class_id=secondary_class_id,class_mix=float(class_mix))
    if tertiary_class_id is not None:
        receipt['parameters'].update(tertiary_class_id=tertiary_class_id,tertiary_class_mix=float(tertiary_class_mix))
    return png,receipt


def infer(request_path,work):
    request=json.loads(Path(request_path).read_text());parameters=request.get('parameters',{})
    png,receipt=synthesize(request['seed'],parameters.get('class_id',207),parameters.get('truncation',.4),request['deadline_at'],secondary_class_id=parameters.get('secondary_class_id'),class_mix=parameters.get('class_mix'),tertiary_class_id=parameters.get('tertiary_class_id'),tertiary_class_mix=parameters.get('tertiary_class_mix'))
    Path(work,'image.png').write_bytes(png);Path(work,'receipt.json').write_text(json.dumps(receipt,sort_keys=True))

if __name__=='__main__':
    import sys
    infer(sys.argv[1],sys.argv[2])
