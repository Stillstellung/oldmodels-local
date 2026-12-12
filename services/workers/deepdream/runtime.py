"""CPU reconstruction of Google DeepDream's original Caffe notebook.

Algorithm adapted from google/deepdream dream.ipynb (2015), Apache-2.0.
Original authors: Alexander Mordvintsev, Christopher Olah, Mike Tyka / Google.
See NOTICE.md. No PyTorch conversion or alternative checkpoint is used.
"""
import hashlib
import io
import json
import os
import subprocess
import sys
import time
from pathlib import Path

NOTEBOOK_REVISION = 'bbc2ddf9e7632cc3f4d3e70211e85ae7169f366f'
PUBLISHED_WEIGHT_SHA1 = '405fc5acd08a3bb12de8ee5e23a96bec22f08204'
ACCESSION_WEIGHT_SHA256 = '6f7101e3a2183738a7125a0c5021ba82a1feb4228c5ca0924d991b6daf6f6fad'
WEIGHT_BYTES = 53533754
END_LAYER = 'inception_4c/output'


def generate(source_id, seed, model_root='/opt/deepdream-model', asset_root='/opt/deepdream-sources', timeout_seconds=590,
             uploaded_source_path=None, uploaded_source_sha256=None, controls=None):
    """Return original PNG bytes and measured receipt for a verified source.

    Caller must enforce process-level timeout as native Caffe calls cannot be
    interrupted by the cooperative deadline between gradient steps.
    """
    try:
        from .controls import DEFAULT_PARAMETERS, validate_parameters
        from .networks import NETWORKS, PLACES_MEAN_BGR, PLACES_MEAN_SHA256
    except ImportError:
        from controls import DEFAULT_PARAMETERS, validate_parameters
        from networks import NETWORKS, PLACES_MEAN_BGR, PLACES_MEAN_SHA256
    parameters = validate_parameters(controls) if controls is not None else dict(DEFAULT_PARAMETERS)
    network_id = parameters['network_id']
    end_layer = parameters['end_layer']
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('Invalid seed')
    uploaded = uploaded_source_path is not None or uploaded_source_sha256 is not None
    if uploaded and (uploaded_source_path is None or uploaded_source_sha256 is None):
        raise ValueError('Uploaded source requires both a private file and SHA-256')
    import numpy as np
    import scipy
    import scipy.ndimage as nd
    from PIL import Image, __version__ as pillow_version
    from google.protobuf import text_format
    import caffe
    from source_resolver import resolve_source, resolve_uploaded_source
    started = time.monotonic()
    source = (resolve_uploaded_source(source_id, uploaded_source_path, uploaded_source_sha256, parameters['width']) if uploaded
              else resolve_source(source_id, Path(asset_root)))
    if (source.width, source.height) != (parameters['width'], parameters['height']):
        raise ValueError('Source dimensions do not match selected DeepDream resolution')
    root = Path(model_root)
    if network_id == 'bvlc-googlenet':
        checkpoint_path = root / 'bvlc_googlenet.caffemodel'
        expected_sha, expected_bytes = ACCESSION_WEIGHT_SHA256, WEIGHT_BYTES
        mean_bgr = [104., 116., 122.]
        expected_prototxt = None
    else:
        spec = NETWORKS[network_id]
        root = root / network_id
        checkpoint_path = root / spec['filename']
        expected_sha, expected_bytes = spec['checkpoint_sha256'], spec['checkpoint_bytes']
        expected_prototxt = spec['prototxt_sha256']
        if hashlib.sha256((root / spec.get('mean_filename', 'places365CNN_mean.binaryproto')).read_bytes()).hexdigest() != spec.get('mean_sha256', PLACES_MEAN_SHA256):
            raise ValueError('Network mean integrity failure')
        mean_bgr = spec.get('mean_bgr', PLACES_MEAN_BGR)
    if checkpoint_path.stat().st_size != expected_bytes:
        raise ValueError('Checkpoint byte count failure')
    weights = checkpoint_path.read_bytes()
    checkpoint_sha256 = hashlib.sha256(weights).hexdigest()
    if checkpoint_sha256 != expected_sha:
        raise ValueError('Checkpoint integrity failure')
    if network_id == 'bvlc-googlenet' and hashlib.sha1(weights).hexdigest() != PUBLISHED_WEIGHT_SHA1:
        raise ValueError('Publisher checkpoint integrity failure')
    inventory = json.loads((root / 'inventory.json').read_text())
    if checkpoint_sha256 != inventory['checkpoint_sha256']:
        raise ValueError('Staged checkpoint changed')
    del weights
    prototxt = (root / 'deploy.prototxt').read_bytes()
    prototxt_sha = hashlib.sha256(prototxt).hexdigest()
    if prototxt_sha != inventory['prototxt_sha256'] or (expected_prototxt and prototxt_sha != expected_prototxt):
        raise ValueError('Network definition changed')
    caffe.set_mode_cpu()
    definition = caffe.io.caffe_pb2.NetParameter()
    text_format.Merge(prototxt.decode('utf-8'), definition)
    if network_id in ('imagenet-vgg16', 'imagenet-vgg19'):
        # Preserve the original convolution prefix; never allocate the dense classifier.
        layers = definition.layers if len(definition.layers) else definition.layer
        matches = [index for index, layer in enumerate(layers) if layer.name == end_layer]
        if len(matches) != 1:
            raise ValueError('VGG objective layer not found exactly once')
        del layers[matches[0] + 1:]
        if len(definition.input_dim) != 4:
            raise ValueError('Unexpected original VGG input dimensions')
        definition.input_dim[0] = 1
    definition.force_backward = True
    patched = Path('/tmp/deepdream-force-backward.prototxt')
    patched.write_text(str(definition))
    net = caffe.Classifier(str(patched), str(checkpoint_path),
                           mean=np.float32(mean_bgr), channel_swap=(2, 1, 0))
    pixels = np.frombuffer(source.pixels_rgb, dtype=np.uint8).reshape(source.height, source.width, 3).astype(np.float32)
    bias = net.transformer.mean['data']
    octaves = [np.float32(np.rollaxis(pixels, 2)[::-1]) - bias]
    for _ in range(parameters['octaves'] - 1):
        octaves.append(nd.zoom(octaves[-1], (1, 1.0 / parameters['octave_scale'], 1.0 / parameters['octave_scale']), order=1))
    rng = np.random.RandomState(seed)  # explicit reconstruction deviation: notebook jitter was unseeded
    src, dst = net.blobs['data'], net.blobs[end_layer]
    detail = np.zeros_like(octaves[-1])
    loaded = time.monotonic()
    for octave, octave_base in enumerate(octaves[::-1]):
        h, w = octave_base.shape[-2:]
        if octave:
            h1, w1 = detail.shape[-2:]
            detail = nd.zoom(detail, (1, 1.0 * h / h1, 1.0 * w / w1), order=1)
        src.reshape(1, 3, h, w)
        src.data[0] = octave_base + detail
        for _ in range(parameters['iterations_per_octave']):
            if time.monotonic() - started >= timeout_seconds:
                raise TimeoutError('DeepDream deadline passed')
            ox, oy = rng.randint(-parameters['jitter'], parameters['jitter'] + 1, 2)
            src.data[0] = np.roll(np.roll(src.data[0], ox, -1), oy, -2)
            net.forward(end=end_layer)
            dst.diff[:] = dst.data  # original objective_L2
            net.backward(start=end_layer)
            gradient = src.diff[0]
            scale = np.abs(gradient).mean()
            if not np.isfinite(scale) or scale <= 0:
                raise ValueError('Invalid gradient')
            src.data[:] += parameters['step_size'] / scale * gradient
            src.data[0] = np.roll(np.roll(src.data[0], -ox, -1), -oy, -2)
            src.data[:] = np.clip(src.data, -bias, 255 - bias)
        detail = src.data[0] - octave_base
    result = np.dstack((src.data[0] + bias)[::-1])
    if not np.isfinite(result).all():
        raise ValueError('Invalid pixels')
    output = io.BytesIO()
    Image.fromarray(np.uint8(np.clip(result, 0, 255))).save(output, format='PNG')
    png = output.getvalue()
    receipt = {
        'measurement_kind': 'measured', 'model_id': 'deepdream', 'fidelity': 'reconstruction',
        'notebook_revision': NOTEBOOK_REVISION, **inventory,
        'source_image_id': source_id, 'source_image_sha256': source.sha256,
        'source_credit': source.credit, 'source_license': source.license, 'seed': seed,
        'parameters': {'width': 512, 'height': 512, 'image_count': 1, 'iterations_per_octave': 10,
                       'octaves': 4, 'octave_scale': 1.4, 'step_size': 1.5, 'jitter': 32,
                       'end_layer': END_LAYER, 'objective': 'objective_L2', 'clip': True,
                       'mean_bgr': [104., 116., 122.], 'channel_swap': [2, 1, 0], 'force_backward': True},
        'versions': {'python': sys.version.split()[0], 'numpy': np.__version__, 'scipy': scipy.__version__,
                     'Pillow': pillow_version, 'caffe_package': subprocess.check_output(
                         ['dpkg-query', '-W', '-f=${Version}', 'python3-caffe'], text=True),
                     'openblas_package': subprocess.check_output(
                         ['dpkg-query', '-W', '-f=${Version}', 'libopenblas0-pthread'], text=True)},
        'precision': 'float32', 'device': 'CPU', 'gpu': None,
        'modal_image_id': os.environ.get('MODAL_IMAGE_ID'), 'container_digest': None,
        'load_seconds': loaded - started, 'inference_seconds': time.monotonic() - loaded,
        'total_function_seconds': time.monotonic() - started,
        'output_sha256': hashlib.sha256(png).hexdigest(), 'output_bytes': len(png),
        'deviations': ['Python 3.9 / Debian Caffe 2018 distribution instead of unspecified notebook environment',
                       'Explicit MT19937 jitter seed; original notebook did not seed NumPy',
                       'Curated 512x512 CC0 source instead of notebook sky1024px.jpg',
                       'PNG output and no notebook visualization; numerical failure/deadline guards'],
        'review': 'Private CPU reference; no claim of public output review',
    }
    if controls is not None:
        receipt['network_id'] = network_id
        receipt['parameters'].update({key: value for key, value in parameters.items() if key != 'model_id'})
        receipt['parameters']['mean_bgr'] = mean_bgr
        if network_id.startswith('places365-'):
            receipt['deviations'].append('Places365 (2016) scene-trained Caffe network with published spatial channel means; extension of the 2015 notebook')
    if network_id in ('bvlc-alexnet', 'places205-alexnet'):
        receipt['deviations'].append(network_id + ': original publisher Caffe checkpoint and spatial channel means; extension of the 2015 notebook')
    if network_id in ('imagenet-vgg16', 'imagenet-vgg19'):
        receipt['derived_prototxt_sha256'] = hashlib.sha256(patched.read_bytes()).hexdigest()
        receipt['graph_policy'] = 'original convolution prefix through selected objective; batch1; no later or dense layers'
        receipt['deviations'].append('Oxford VGG ImageNet network; original BGR mean pixels; graph truncated after selected convolution before dense classifier')
    if uploaded:
        receipt['policy_version'] = 'deepdream-upload-controls-v2' if controls is not None else 'uploaded-image-v1'
        receipt['policy_allowed'] = True
        receipt['input_validation'] = f"private upload; SHA-256 verified; {source.width}x{source.height} RGB PNG; at most {1 if source.width == 512 else 4} MiB"
        receipt['deviations'][2] = f'User-provided normalized {source.width}x{source.height} RGB PNG instead of notebook sky1024px.jpg'
        receipt['review'] = 'Private user upload; input validation only, no content safety classifier'
    return png, receipt


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source_id')
    parser.add_argument('seed', type=int)
    parser.add_argument('--uploaded-source-path', type=Path)
    parser.add_argument('--uploaded-source-sha256')
    parser.add_argument('--controls-json', type=Path)
    parser.add_argument('--timeout-seconds', type=float, default=115)
    args = parser.parse_args()
    controls = None
    if args.controls_json is not None:
        if args.controls_json.stat().st_size > 4096:
            parser.error('Controls file exceeds size limit')
        controls = json.loads(args.controls_json.read_text())
    if not 0 < args.timeout_seconds <= 590:
        parser.error('Invalid deadline')
    if (args.uploaded_source_path is None) != (args.uploaded_source_sha256 is None):
        parser.error('Both --uploaded-source-path and --uploaded-source-sha256 are required together')
    png, receipt = generate(args.source_id, args.seed, uploaded_source_path=args.uploaded_source_path,
                            uploaded_source_sha256=args.uploaded_source_sha256, controls=controls,
                            timeout_seconds=args.timeout_seconds)
    Path('/tmp/deepdream-output.png').write_bytes(png)
    Path('/tmp/deepdream-receipt.json').write_text(json.dumps(receipt, indent=2))
