"""NumPy decoder for the author's pinned 2014 MNIST VAE weights; no training."""
import hashlib
import io
import json
import math
from pathlib import Path
import platform
import tarfile
import time
import zipfile
import numpy as np
from PIL import Image, __version__ as pillow_version

LOCK = json.loads(Path(__file__).with_name('artifact-lock.json').read_text())
SHAPES = {'b0': (500, 1), 'b1': (500, 1), 'out_b': (784, 1), 'out_w': (784, 500), 'w0': (500, 50), 'w1': (500, 500)}


def deadline(deadline_at):
    if time.time() >= deadline_at: raise TimeoutError('VAE inference deadline passed')


def parse_weights(raw, deadline_at):
    """Read exactly two bounded archive members; never extract paths or deserialize objects."""
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as archive:
        members = []
        for member in archive:
            if len(members) >= 2 or not member.isfile() or member.name not in ('names.txt', 'arrays.npz') or member.name in [m.name for m in members]:
                raise ValueError('Invalid VAE archive members')
            if not 0 < member.size <= (128 if member.name == 'names.txt' else 3_000_000):
                raise ValueError('Invalid VAE archive size')
            members.append(member)
        if len(members) != 2: raise ValueError('Incomplete VAE archive')
        names = archive.extractfile('names.txt').read().decode('ascii').splitlines()
        if len(names) != len(SHAPES) or set(names) != set(SHAPES): raise ValueError('Invalid VAE parameter names')
        arrays = archive.extractfile('arrays.npz').read()
    deadline(deadline_at)
    result = {}
    with zipfile.ZipFile(io.BytesIO(arrays)) as archive:
        expected = {f'arr_{i}.npy' for i in range(len(names))}
        if len(archive.infolist()) != len(expected) or set(archive.namelist()) != expected:
            raise ValueError('Invalid VAE array inventory')
        for i, name in enumerate(names):
            deadline(deadline_at)
            member = archive.getinfo(f'arr_{i}.npy')
            if member.file_size > math.prod(SHAPES[name])*4+512: raise ValueError('Oversized VAE array')
            data = archive.read(member)
            stream = io.BytesIO(data)
            version = np.lib.format.read_magic(stream)
            if version != (1, 0): raise ValueError('Unsupported VAE array format')
            shape, fortran, dtype = np.lib.format.read_array_header_1_0(stream)
            if shape != SHAPES[name] or dtype != np.dtype('<f4') or dtype.hasobject:
                raise ValueError('Invalid VAE array shape or dtype')
            value = np.load(io.BytesIO(data), allow_pickle=False)
            if not np.isfinite(value).all(): raise ValueError('Nonfinite VAE weights')
            result[name] = np.ascontiguousarray(value)
    return result


def load_weights(weights_path, deadline_at):
    path = Path(weights_path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size != LOCK['bytes']:
        raise ValueError('VAE checkpoint size mismatch')
    deadline(deadline_at)
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != LOCK['sha256']: raise ValueError('VAE checkpoint hash mismatch')
    return parse_weights(raw, deadline_at)


def decode(weights, latent, deadline_at):
    if latent.shape != (50, 1) or latent.dtype != np.float32 or not np.isfinite(latent).all(): raise ValueError('Invalid VAE latent vector')
    h = latent
    for layer in ('0', '1'):
        deadline(deadline_at)
        h = np.logaddexp(np.float32(0), np.einsum('ij,jk->ik', weights['w'+layer], h, optimize=False) + weights['b'+layer])
    deadline(deadline_at)
    logits = np.einsum('ij,jk->ik', weights['out_w'], h, optimize=False) + weights['out_b']
    # Stable sigmoid, mathematically matching the author's Bernoulli decoder.
    return np.exp(-np.logaddexp(np.float32(0), -logits)).reshape(28, 28)


def synthesize(seed, deadline_at, weights_path):
    started = time.monotonic()
    if type(seed) is not int or not 0 <= seed <= 4294967295: raise ValueError('Invalid VAE seed')
    if type(deadline_at) not in (int, float) or not math.isfinite(deadline_at) or not time.time() < deadline_at <= time.time()+120:
        raise ValueError('Invalid VAE deadline')
    weights = load_weights(weights_path, deadline_at)
    loaded = time.monotonic()
    # Legacy RandomState retains the author's np.random.standard_normal family of sampling.
    latent = np.random.RandomState(seed).standard_normal((50, 1)).astype(np.float32)
    probabilities = decode(weights, latent, deadline_at)
    if not np.isfinite(probabilities).all() or np.any(probabilities < 0) or np.any(probabilities > 1): raise ValueError('Invalid VAE output')
    gray = (probabilities*255).astype(np.uint8)
    buffer = io.BytesIO(); Image.fromarray(gray).convert('RGB').save(buffer, format='PNG'); png = buffer.getvalue()
    deadline(deadline_at)
    return png, {'source_checkpoint_sha256':LOCK['sha256'], 'weights_sha256':LOCK['sha256'],
        'source_revision':LOCK['source_revision'], 'seed':seed, 'width':28, 'height':28,
        'output_sha256':hashlib.sha256(png).hexdigest(), 'output_bytes':len(png),
        'load_seconds':loaded-started, 'inference_seconds':time.monotonic()-loaded,
        'total_function_seconds':time.monotonic()-started, 'precision':'float32', 'fidelity':'reconstruction',
        'decoder_activation':'softplus', 'output_representation':'bernoulli mean',
        'versions':{'python':platform.python_version(),'numpy':np.__version__,'pillow':pillow_version}}
