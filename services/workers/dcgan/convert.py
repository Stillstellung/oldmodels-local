"""Convert the locked original Torch7 netG without executing serialized code."""
import argparse
import hashlib
import json
from pathlib import Path
import torch
import torchfile

from model import Generator

LOCK = json.loads((Path(__file__).parent / 'artifact-lock.json').read_text())


def _tensor(value, shape, name):
    if getattr(value, 'shape', None) != shape:
        raise ValueError(f'{name} shape mismatch')
    result = torch.from_numpy(value.copy()).float()
    if not torch.isfinite(result).all():
        raise ValueError(f'{name} contains non-finite values')
    return result


def convert(source: Path, destination: Path):
    raw = source.read_bytes()
    if len(raw) != LOCK['source_bytes'] or hashlib.sha256(raw).hexdigest() != LOCK['source_sha256']:
        raise ValueError('source checkpoint does not match artifact lock')
    root = torchfile.load(str(source))
    modules = root._obj.get(b'modules')
    expected = [(1, 100, 512), (4, 512, 256), (7, 256, 128), (10, 128, 64), (13, 64, 3)]
    if root._typename != b'nn.Sequential' or not isinstance(modules, list) or len(modules) != 15:
        raise ValueError('unexpected Torch7 generator graph')
    expected_types = [b'nn.View', b'nn.SpatialFullConvolution', b'nn.SpatialBatchNormalization', b'nn.ReLU',
        b'nn.SpatialFullConvolution', b'nn.SpatialBatchNormalization', b'nn.ReLU',
        b'nn.SpatialFullConvolution', b'nn.SpatialBatchNormalization', b'nn.ReLU',
        b'nn.SpatialFullConvolution', b'nn.SpatialBatchNormalization', b'nn.ReLU',
        b'nn.SpatialFullConvolution', b'nn.Tanh']
    if [module._typename for module in modules] != expected_types: raise ValueError('unexpected module sequence')
    view = modules[0]._obj
    if view.get(b'numInputDims') != 1 or view.get(b'numElements') != 100 or list(view.get(b'size', [])) != [100, 1, 1]: raise ValueError('unexpected latent reshape')
    state = {}
    for module_index, input_channels, output_channels in expected:
        module = modules[module_index]._obj
        if modules[module_index]._typename != b'nn.SpatialFullConvolution':
            raise ValueError(f'expected convolution at module {module_index}')
        expected_stride = 1 if module_index == 1 else 2
        if any(module.get(key) != value for key, value in ((b'dW', expected_stride), (b'dH', expected_stride), (b'padW', 0 if expected_stride == 1 else 1), (b'padH', 0 if expected_stride == 1 else 1), (b'kW', 4), (b'kH', 4), (b'nInputPlane', input_channels), (b'nOutputPlane', output_channels))):
            raise ValueError(f'convolution geometry mismatch at module {module_index}')
        if module.get(b'adjW') not in (None, 0) or module.get(b'adjH') not in (None, 0):
            raise ValueError(f'unexpected transposed convolution adjustment at module {module_index}')
        target_index = module_index - 1
        state[f'main.{target_index}.weight'] = _tensor(module[b'weight'], (input_channels, output_channels, 4, 4), f'conv {module_index} weight')
        state[f'main.{target_index}.bias'] = _tensor(module[b'bias'], (output_channels,), f'conv {module_index} bias')
        if module_index != 13:
            norm = modules[module_index + 1]._obj
            if modules[module_index + 1]._typename != b'nn.SpatialBatchNormalization':
                raise ValueError(f'expected batch norm after module {module_index}')
            norm_target = target_index + 1
            state[f'main.{norm_target}.weight'] = _tensor(norm[b'weight'], (output_channels,), f'bn {module_index} weight')
            state[f'main.{norm_target}.bias'] = _tensor(norm[b'bias'], (output_channels,), f'bn {module_index} bias')
            # Legacy Torch nn.BatchNormalization stores inverse standard deviation
            # in running_std (see its versioned file loader), not standard deviation.
            std = _tensor(norm[b'running_std'], (output_channels,), f'bn {module_index} running std')
            state[f'main.{norm_target}.running_mean'] = _tensor(norm[b'running_mean'], (output_channels,), f'bn {module_index} running mean')
            eps = float(norm[b'eps'])
            if eps != 1e-5: raise ValueError(f'bn {module_index} epsilon mismatch')
            variance = std.reciprocal().square().sub(eps)
            if not torch.all(variance > 0): raise ValueError(f'bn {module_index} invalid running variance')
            state[f'main.{norm_target}.running_var'] = variance
            state[f'main.{norm_target}.num_batches_tracked'] = torch.tensor(0, dtype=torch.long)
    model = Generator(); model.load_state_dict(state, strict=True)
    destination.parent.mkdir(parents=True, exist_ok=True)
    torch.save(model.state_dict(), destination)
    return {'source_sha256': LOCK['source_sha256'], 'converted_sha256': hashlib.sha256(destination.read_bytes()).hexdigest(), 'bytes': destination.stat().st_size}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    print(json.dumps(convert(args.source, args.destination), sort_keys=True))
