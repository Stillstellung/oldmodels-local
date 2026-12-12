"""CPU reconstruction of Hesse's pinned 2017 browser generator, not Torch facade.

The publisher's quantized .pict tensor values are decoded verbatim. Operations
follow server/static/index.html:model; PyTorch supplies CPU kernels only.
"""
import hashlib
import json
import math
from pathlib import Path
import struct

LOCK = json.loads(Path(__file__).with_name('edges-lock.json').read_text())
PRESET_IDS = tuple(LOCK['models'])
DEVIATIONS = ['Original Hesse browser-export quantized weights; not raw training checkpoint.',
    'Original deeplearn.js generator operations reconstructed with PyTorch CPU float32 kernels; numerical rounding can differ.',
    'Per-image spatial batch statistics and omitted dropout match the published browser demo.',
    'Private 512-pixel grayscale drawing resized to 256 with nearest neighbor; original demo accepts a 256-pixel canvas.']


def load_pict(path, preset_id):
    """Verify identity first, then parse bounded data-only binary (never pickle)."""
    import numpy as np
    spec = LOCK['models'][preset_id]
    path = Path(path)
    if path.stat().st_size != spec['bytes']: raise ValueError('Export byte size mismatch')
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != spec['sha256']: raise ValueError('Export SHA256 mismatch')
    parts = []; position = 0
    for cap in (65536, 1024, 55000000):
        if position + 4 > len(data): raise ValueError('Missing segment length')
        length = struct.unpack_from('>I', data, position)[0]; position += 4
        if length > cap or position + length > len(data): raise ValueError('Invalid segment')
        parts.append(data[position:position+length]); position += length
    if position != len(data) or len(parts[1]) != 1024: raise ValueError('Invalid export framing')
    shapes = json.loads(parts[0]); codebook = np.frombuffer(parts[1], dtype='<f4')
    if not np.isfinite(codebook).all(): raise ValueError('Nonfinite quantization codebook')
    expected = expected_shapes(); weights = {}; position = 0
    if not isinstance(shapes, list) or len(shapes) != len(expected): raise ValueError('Unexpected tensor inventory')
    for entry in shapes:
        name = entry.get('name'); shape = entry.get('shape')
        if name in weights or name not in expected or shape != expected[name]: raise ValueError('Unexpected tensor shape/name')
        length = math.prod(shape)
        if position + length > len(parts[2]): raise ValueError('Truncated tensor')
        weights[name] = codebook[np.frombuffer(parts[2], dtype=np.uint8, count=length, offset=position)].reshape(shape).copy()
        position += length
    if position != len(parts[2]): raise ValueError('Trailing tensor data')
    return weights


def expected_shapes():
    result = {}; channels = [3,64,128,256,512,512,512,512,512]
    for i in range(1,9):
        scope = 'generator/encoder_%d/' % i; out = channels[i]
        result[scope+'conv2d/kernel'] = [4,4,channels[i-1],out]
        result[scope+'conv2d/bias'] = [out]
        if i != 1:
            result[scope+'batch_normalization/gamma'] = [out]
            result[scope+'batch_normalization/beta'] = [out]
            # Present in the historical export but ignored by its browser generator.
            result[scope+'batch_normalization/moving_mean'] = [out]
            result[scope+'batch_normalization/moving_variance'] = [out]
    current = 512
    for i in range(8,0,-1):
        scope = 'generator/decoder_%d/' % i
        inp = current if i == 8 else current + channels[i]
        out = channels[i-1]
        result[scope+'conv2d_transpose/kernel'] = [4,4,out,inp]
        result[scope+'conv2d_transpose/bias'] = [out]
        if i != 1:
            result[scope+'batch_normalization/gamma'] = [out]
            result[scope+'batch_normalization/beta'] = [out]
            # Present in the historical export but ignored by its browser generator.
            result[scope+'batch_normalization/moving_mean'] = [out]
            result[scope+'batch_normalization/moving_variance'] = [out]
        current = out
    return result


def infer(rgb, weights):
    import torch
    import torch.nn.functional as f
    import numpy as np
    if rgb.shape != (256,256,3) or rgb.dtype != np.uint8: raise ValueError('Expected 256 RGB uint8')
    weights = {k:torch.from_numpy(v) for k,v in weights.items()}
    def conv(x, scope, transpose=False):
        kind = 'conv2d_transpose' if transpose else 'conv2d'
        # TF HWIO (conv) / HWOI (transpose) to PyTorch OIHW / IOHW.
        kernel = weights[scope+'/'+kind+'/kernel'].permute(3,2,0,1).contiguous()
        bias = weights[scope+'/'+kind+'/bias']
        return (f.conv_transpose2d if transpose else f.conv2d)(x,kernel,bias,stride=2,padding=1)
    def norm(x,scope):
        mean = x.mean(dim=(2,3),keepdim=True)
        variance = ((x-mean)**2).mean(dim=(2,3),keepdim=True)
        gamma = weights[scope+'/batch_normalization/gamma'][None,:,None,None]
        beta = weights[scope+'/batch_normalization/beta'][None,:,None,None]
        return (x-mean)*torch.rsqrt(variance+1e-5)*gamma+beta
    with torch.inference_mode():
        x = torch.from_numpy(rgb.copy()).permute(2,0,1)[None].float().div(255).mul(2).sub(1)
        layers = [conv(x,'generator/encoder_1')]
        for i in range(2,9):
            scope='generator/encoder_%d'%i
            layers.append(norm(conv(f.leaky_relu(layers[-1],.2),scope),scope))
        for i in range(8,1,-1):
            x=layers[-1] if i==8 else torch.cat((layers[-1],layers[i-1]),dim=1)
            scope='generator/decoder_%d'%i
            layers.append(norm(conv(f.relu(x),scope,True),scope))
        x=torch.cat((layers[-1],layers[0]),dim=1)
        out=torch.tanh(conv(f.relu(x),'generator/decoder_1',True)).add(1).div(2)
        if out.shape != (1,3,256,256) or not torch.isfinite(out).all(): raise ValueError('Invalid generated tensor')
        # JS Uint8ClampedArray uses nearest-even tie rounding, unlike facade truncation.
        return np.clip(np.rint(out[0].permute(1,2,0).numpy().astype(np.float64)*255),0,255).astype(np.uint8)
