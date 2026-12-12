"""Python 3.6 subprocess: original TF1 StyleGAN, fixed 1024-square FFHQ preset."""
import hashlib
import json
import os
from pathlib import Path
import pickle
import re
import sys
import time

try:
    from . import controls, domain_controls
except ImportError:
    import controls, domain_controls

PRESET_ID = 'ffhq-1024-seeded-fixed-noise-v1'
WEIGHTS_SHA256 = 'f277a43711447812d809b2fdd7748b945cfd7bdcd391d66e557a68d590309aab'
WEIGHTS_BYTES = 324733157
CODE_REVISION = '1e0d5c781384ef12b50ef20a62fee5d78b38e88f'


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', value) is not None


def validate_request(request, current_time=None):
    fields = {'seed', 'preset_id', 'run_id', 'attempt_id', 'deadline_at'}
    if isinstance(request, dict) and request.get('preset_id') in (controls.PRESET_ID,) + tuple(domain_controls.PRESETS):
        fields.add('parameters')
    if not isinstance(request, dict) or set(request) != fields:
        raise ValueError('Invalid request fields')
    if type(request['seed']) is not int or not 0 <= request['seed'] <= 4294967295:
        raise ValueError('Invalid seed')
    if request['preset_id'] not in (PRESET_ID, controls.PRESET_ID) + tuple(domain_controls.PRESETS) or not valid_id(request['run_id']) or not valid_id(request['attempt_id']):
        raise ValueError('Invalid preset or identity')
    if request['preset_id'] == controls.PRESET_ID:
        controls.validate_parameters(request['parameters'])
    elif request['preset_id'] in domain_controls.PRESETS:
        domain_controls.validate_parameters(request['parameters'], request['preset_id'])
    now = time.time() if current_time is None else current_time
    deadline = request['deadline_at']
    if type(deadline) not in (int, float) or not now < deadline <= now + 420:
        raise ValueError('Invalid or expired deadline')


def verify_checkpoint(model_root, domain=None):
    checkpoint = model_root / (domain['domain'] + '.pkl' if domain else 'ffhq.pkl')
    expected_bytes = domain['weights_bytes'] if domain else WEIGHTS_BYTES
    expected_sha = domain['weights_sha256'] if domain else WEIGHTS_SHA256
    sha = hashlib.sha256()
    with checkpoint.open('rb') as stream:
        for chunk in iter(lambda: stream.read(4 * 1024 * 1024), b''):
            sha.update(chunk)
    if checkpoint.stat().st_size != expected_bytes or sha.hexdigest() != expected_sha:
        raise RuntimeError('Checkpoint integrity failure before pickle load')
    return checkpoint


#: The corrupt run that made this check necessary reported max 6.35e12 where
#: correct output is about [-1, 1]. Deliberately loose: this is not a quality
#: judgement, it is a "did the GPU toolchain actually work" question.
SANE_ABSOLUTE_MAXIMUM = 100.0


def assert_generator_sane(generator_ema, np):
    """One forward pass whose raw floats must be numerically plausible.

    StyleGAN's own output transform converts to uint8 by scaling and clipping, so
    a numerically broken graph is invisible by the time anything can be inspected:
    the 2018 CUDA toolchain cannot target this GPU, every convolution came back
    wrong, and the clip turned max 6.35e12 into a uniformly white image whose
    receipt was flawless in every other respect. Reading the raw tensor is the
    only cheap way to see that, and unlike a reference comparison it needs no
    archived image and no knowledge of what the picture should contain.

    Request-independent on purpose. A broken toolchain corrupts any input, so a
    fixed probe latent tests the environment rather than the caller's seed, and
    the result is recorded in the receipt as evidence the check actually ran.
    """
    probe = np.random.RandomState(0).randn(1, generator_ema.input_shape[1])
    raw = generator_ema.run(probe, None, truncation_psi=0.7, truncation_cutoff=8,
                            randomize_noise=False)
    finite = bool(np.isfinite(raw).all())
    worst = float(np.max(np.abs(raw))) if finite else float('inf')
    if not finite or worst > SANE_ABSOLUTE_MAXIMUM:
        raise RuntimeError(
            'Generator output is not numerically plausible: max absolute value %.6g, '
            'all finite %s, expected about [-1, 1]. This is what a GPU toolchain that '
            'cannot target this card looks like, and the published image would have '
            'been blank.' % (worst, finite))
    return worst


#: The reference runtime, as services/providers/stylegan-output.mjs pins it.
REFERENCE_TENSORFLOW = '1.15.5'
REFERENCE_NUMPY = '1.18.5'
REFERENCE_PYTHON_PREFIX = '3.6.9'


def environment_deviations(versions, python_version):
    """Departures from the reference runtime, derived rather than asserted.

    The receipt has to be true on whichever provider produced it, so these are
    read off the recorded environment instead of a literal list that would be
    wrong on the other one.

    Read from the installed distribution rather than tf.__version__, which is
    where this went wrong first: NVIDIA's rebuild still reports 1.15.5 from the
    module, and only the package version carries the +nv suffix. Since the
    package version is also what the verifier compares, comparing the same value
    keeps the receipt and the check in step.
    """
    deviations = []
    if versions.get('tensorflow-gpu') != REFERENCE_TENSORFLOW:
        deviations.append('TensorFlow rebuilt by NVIDIA against CUDA 11.8; the pinned build '
                          'targets CUDA 10.0, whose compiler cannot emit sm_86')
    if not python_version.startswith(REFERENCE_PYTHON_PREFIX) or versions.get('numpy') != REFERENCE_NUMPY:
        deviations.append('Python and numpy as shipped by the NVIDIA TF1 container rather than '
                          'the original image')
    return deviations


def generate(request, destination, model_root=Path('/opt/stylegan')):
    validate_request(request)
    started = time.monotonic()
    domain = None
    if request['preset_id'] in domain_controls.PRESETS:
        inventory = json.loads((model_root / 'domains.json').read_text())
        domain = next(item for item in inventory['domains'] if item['preset_id'] == request['preset_id'])
    checkpoint = verify_checkpoint(model_root, domain)
    resolution = domain['resolution'] if domain else 1024
    width, height = (domain['width'], domain['height']) if domain else (1024, 1024)
    sys.path.insert(0, str(model_root / 'code'))
    import numpy as np
    import tensorflow as tf
    from tensorflow.python.client import device_lib
    import PIL.Image
    import pkg_resources
    import dnnlib.tflib as tflib

    if tf.__version__ != '1.15.5' or not tf.test.is_gpu_available(cuda_only=True):
        raise RuntimeError('Original TF1 preset requires its selected GPU runtime')
    tflib.init_tf({'rnd.np_random_seed': request['seed'], 'rnd.tf_random_seed': request['seed']})
    # Only the author-linked, hash-locked object is ever deserialized. The
    # subprocess has no application credentials and the enclosing worker is offline.
    with checkpoint.open('rb') as source:
        _generator, _discriminator, generator_ema = pickle.load(source)
    if generator_ema.input_shape != [None, 512] or generator_ema.output_shape != [None, 3, resolution, resolution]:
        raise RuntimeError('Unexpected FFHQ network shape')
    loaded = time.monotonic()
    guard_max_abs = assert_generator_sane(generator_ema, np)
    guarded = time.monotonic()
    control_details = None
    if request['preset_id'] == PRESET_ID:
        latent = np.random.RandomState(request['seed']).randn(1, generator_ema.input_shape[1])
        images = generator_ema.run(latent, None, truncation_psi=0.7, truncation_cutoff=8,
            randomize_noise=False, output_transform=dict(func=tflib.convert_images_to_uint8, nchw_to_nhwc=True))
    elif domain is not None:
        images, control_details = domain_controls.generate_controlled(generator_ema, request['seed'], request['parameters'], request['preset_id'], np, tflib)
    else:
        images, control_details = controls.generate_controlled(generator_ema, request['seed'], request['parameters'], np, tflib)
    if images.shape != (1, height, width, 3) or images.dtype != np.uint8:
        raise RuntimeError('Unexpected FFHQ output shape or type')
    if time.time() >= request['deadline_at']:
        raise TimeoutError('Attempt deadline passed')
    destination.mkdir(parents=True, exist_ok=True)
    output = destination / 'image.png'
    PIL.Image.fromarray(images[0], 'RGB').save(str(output), format='PNG')
    png = output.read_bytes()
    versions = dict(sorted((dist.key, dist.version) for dist in pkg_resources.working_set))
    receipt = {
        'model_id': 'stylegan', 'preset_id': request['preset_id'], 'run_id': request['run_id'], 'attempt_id': request['attempt_id'],
        'seed': request['seed'], 'measurement_kind': 'measured', 'fidelity': 'reconstruction',
        'code_revision': CODE_REVISION, 'weights_sha256': domain['weights_sha256'] if domain else WEIGHTS_SHA256,
        'parameters': {'width': 1024, 'height': 1024, 'image_count': 1, 'truncation_psi': 0.7,
                       'truncation_cutoff': 8, 'randomize_noise': False, 'latent': 'numpy.RandomState(seed).randn(1,512)'},
        'deviations': ['TF1.15.5 environment recovery rather than an independently recovered 2019 package lock',
                       'Fixed saved synthesis noise; original minimal example randomizes noise'],
        'precision': 'float32', 'output_sha256': hashlib.sha256(png).hexdigest(), 'output_bytes': len(png),
        'load_seconds': loaded - started, 'inference_seconds': time.monotonic() - guarded,
        'guard_seconds': guarded - loaded, 'guard_max_abs': guard_max_abs,
        'total_function_seconds': time.monotonic() - started, 'python': sys.version,
        'versions': versions,
        'tensorflow_gpu_device': tf.test.gpu_device_name(),
        'gpu_devices': [device.physical_device_desc for device in device_lib.list_local_devices() if device.device_type == 'GPU'],
        'moderation': 'not implemented; private review required',
    }
    if control_details is not None:
        receipt['parameters'] = dict(request['parameters'])
        receipt['controls'] = control_details
        receipt['controls_code_sha256'] = hashlib.sha256(Path(controls.__file__).read_bytes()).hexdigest()
        receipt['deviations'] = list(controls.DEVIATIONS)
    if domain is not None:
        receipt['domain'] = domain['domain']
        receipt['domain_controls_code_sha256'] = hashlib.sha256(Path(domain_controls.__file__).read_bytes()).hexdigest()
        receipt['weights_bytes'] = domain['weights_bytes']
        receipt['crop'] = domain['crop']
        receipt['deviations'] = ['Original TF1 mapping/synthesis controls; recovered environment remains a reconstruction',
            'LSUN domain layer counts; fine styles and noise stop at the selected network resolution',
            'Author cars crop removes 64px top and bottom padding' if domain['domain'] == 'cars' else 'Original square LSUN output; no output crop']
    # Appended last, because the branches above replace the list rather than
    # extend it, and a departure from the reference runtime is true of every
    # preset regardless of which one ran.
    receipt['deviations'] = list(receipt['deviations']) + environment_deviations(versions, sys.version)
    (destination / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    return receipt


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: runner.py request.json output-directory')
    request_file = Path(sys.argv[1])
    if request_file.stat().st_size > 8192:
        raise ValueError('Request too large')
    generate(json.loads(request_file.read_text()), Path(sys.argv[2]))
