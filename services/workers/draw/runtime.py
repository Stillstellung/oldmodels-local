"""CPU-only prior sampling from Eric Jang's recovered 2016 DRAW checkpoint."""
from __future__ import annotations
import hashlib
import io
import os
from pathlib import Path
import time
import numpy as np
import PIL
from PIL import Image

SOURCE_SHA256 = 'c8df272e79817c0308a6cd615bb205aa16c1c32f2cd93c8247f1f3ceedbd0f07'
WEIGHTS_SHA256 = 'b49720f8efe94c6b8b5fe03feeae777760ac7756621dc83ea73c8c940fabba82'
SHAPES = {'lstm_w':(266,1024),'lstm_b':(1024,), 'attention_w':(256,5),
          'attention_b':(5,), 'patch_w':(256,25),'patch_b':(25,)}

def _sigmoid(x):
    return np.exp(-np.logaddexp(np.float32(0), -x))

def _decode(weights, latents, deadline_at):
    hidden = np.zeros((1,256), dtype=np.float32)
    cell = np.zeros_like(hidden)
    canvas = np.zeros((28,28), dtype=np.float32)
    grid = np.arange(5, dtype=np.float32).reshape(5,1)
    pixels = np.arange(28, dtype=np.float32).reshape(1,28)
    for latent in latents:
        if time.time() >= deadline_at:
            raise TimeoutError('DRAW generation deadline exceeded')
        gates = np.concatenate((latent.reshape(1,10),hidden),axis=1) @ weights['lstm_w'] + weights['lstm_b']
        i,j,f,o = np.split(gates,4,axis=1)
        cell = _sigmoid(f+np.float32(1))*cell + _sigmoid(i)*np.tanh(j)
        hidden = _sigmoid(o)*np.tanh(cell)
        gx,gy,log_sigma2,log_delta,log_gamma = (hidden @ weights['attention_w'] + weights['attention_b'])[0]
        # Preserve the Python 2 integer division in the checkpoint-era author code.
        gx,gy = np.float32(14)*(gx+np.float32(1)), np.float32(14)*(gy+np.float32(1))
        sigma2 = np.exp(log_sigma2)
        delta = np.float32(6)*np.exp(log_delta)
        def filters(center):
            means = center + (grid-np.float32(2.5))*delta
            bank = np.exp(-np.square(pixels-means)/(np.float32(2)*sigma2))
            return bank / np.maximum(bank.sum(axis=1,keepdims=True),np.float32(1e-8))
        fx,fy = filters(gx),filters(gy)
        patch = (hidden @ weights['patch_w'] + weights['patch_b']).reshape(5,5)
        canvas += (fy.T @ (patch @ fx)) / np.exp(log_gamma)
    if not np.isfinite(canvas).all():
        raise RuntimeError('DRAW produced non-finite values')
    return _sigmoid(canvas)

def synthesize(seed: int, deadline_at: float, weights_path=None):
    """Return a native 28×28 PNG and receipt; deadline_at is UTC Unix seconds."""
    if isinstance(seed,bool) or not isinstance(seed,int) or not 0 <= seed <= 4294967295:
        raise ValueError('seed must be an integer from 0 through 4294967295')
    if not np.isfinite(deadline_at) or time.time() >= deadline_at:
        raise TimeoutError('DRAW generation deadline exceeded')
    started = time.perf_counter()
    path = Path(weights_path or os.environ.get('DRAW_WEIGHTS_PATH','/models/draw/decoder.npz'))
    data = path.read_bytes()
    actual_hash = hashlib.sha256(data).hexdigest()
    if actual_hash != WEIGHTS_SHA256:
        raise ValueError('DRAW decoder checksum mismatch')
    with np.load(io.BytesIO(data), allow_pickle=False) as archive:
        if set(archive.files) != set(SHAPES):
            raise ValueError('Unexpected DRAW decoder keys')
        weights = {key:archive[key] for key in SHAPES}
    for key,shape in SHAPES.items():
        if weights[key].shape != shape or weights[key].dtype != np.float32 or not np.isfinite(weights[key]).all():
            raise ValueError('Invalid DRAW decoder tensor: '+key)
    loaded = time.perf_counter()
    noise = np.random.RandomState(seed).normal(size=(1,10)).astype(np.float32)
    latents = np.repeat(noise,10,axis=0)
    probabilities = _decode(weights,latents,min(deadline_at,time.time()+120))
    image = Image.fromarray(np.rint(probabilities*255).astype(np.uint8)).convert('RGB')
    output = io.BytesIO()
    image.save(output,format='PNG')
    png = output.getvalue()
    return png, {'seed':seed, 'inference_seconds':time.perf_counter()-loaded,
                 'load_seconds':loaded-started, 'precision':'float32',
                 'versions':{'numpy':np.__version__,'pillow':PIL.__version__},
                 'source_checkpoint_sha256':SOURCE_SHA256,'weights_sha256':actual_hash,
                 'output_sha256':hashlib.sha256(png).hexdigest(),'output_bytes':len(png),
                 'sampling':'shared standard-normal prior noise, 10 steps',
                 'implementation':'Eric Jang 2016 DRAW; Python 2 attention arithmetic'}
