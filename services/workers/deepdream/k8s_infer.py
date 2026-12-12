"""DeepDream on Kubernetes: the equivalent of modal_service.py::generate_deepdream.

Like sd-1-4, DeepDream has no run_to_volume of its own. Its production entry
point is inlined in services/workers/sd14/modal_service.py (generate_deepdream,
lines 188-238), which cannot be imported here because that module builds Modal
images at import time. So this is a transcription of that function, and it is
kept deliberately close to the original: the argument order, the validation, the
subprocess environment, the receipt envelope and the private-path cleanup are
all the original's, because services/providers/deepdream-output.mjs asserts the
result of every one of them.

runtime.py itself is untouched and still runs as a subprocess, exactly as it did
on Modal, which is what keeps the pinned Debian Caffe stack the thing producing
the image.
"""
import hashlib
import json
import os
import re
import subprocess
import time
from pathlib import Path

#: services/http/deepdream-admission.mjs:28. The controls preset is the only one
#: that forwards caller-chosen parameters to the worker.
CONTROLS_PRESET = 'deepdream-controls-v2'
FIXED_SOURCES = ('deepdream-src-sky-01', 'deepdream-src-foliage-01')
UPLOAD_ID = re.compile(r'upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}')
RESULTS_ROOT = Path(os.environ.get('OLD_MODELS_RESULTS_ROOT', '/results'))


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', value) is not None


def run_to_volume(source_id, seed, deadline_at, run_id, attempt_id, volume,
                  source_png=None, source_sha=None, parameters=None):
    private_paths = [Path('/tmp/' + name) for name in ('deepdream-private-source.png', 'deepdream-controls.json',
                                                       'deepdream-output.png', 'deepdream-receipt.json')]
    for path in private_paths: path.unlink(missing_ok=True)
    try:
        uploaded = isinstance(source_id, str) and UPLOAD_ID.fullmatch(source_id) is not None
        if not valid_id(run_id) or not valid_id(attempt_id) or (not uploaded and source_id not in FIXED_SOURCES) \
                or type(seed) is not int or not 0 <= seed <= 4294967295:
            raise ValueError('Invalid source request')
        extended = parameters and (parameters.get('width') == 1024 or parameters.get('network_id', '').startswith('imagenet-vgg'))
        remaining = min(275 if extended else 115 if parameters is not None else 85, deadline_at - time.time())
        if remaining <= 0:
            raise TimeoutError('Attempt deadline passed')
        command = ['/usr/bin/python3', '/opt/deepdream/runtime.py', source_id, str(seed),
                   '--timeout-seconds', str(max(1, remaining - 2))]
        if parameters is not None:
            if not uploaded: raise ValueError('Controls require private upload')
            Path('/tmp/deepdream-controls.json').write_text(json.dumps(parameters))
            command += ['--controls-json', '/tmp/deepdream-controls.json']
        if uploaded:
            limit = (4 if parameters and parameters.get('width') == 1024 else 1) * 1024 * 1024
            if not isinstance(source_png, bytes) or not 0 < len(source_png) <= limit \
                    or hashlib.sha256(source_png).hexdigest() != source_sha:
                raise ValueError('Invalid private source integrity')
            Path('/tmp/deepdream-private-source.png').write_bytes(source_png)
            command += ['--uploaded-source-path', '/tmp/deepdream-private-source.png',
                        '--uploaded-source-sha256', source_sha]
        elif source_png is not None or source_sha is not None:
            raise ValueError('Unexpected source bytes')
        environment = {key: os.environ[key] for key in
                       ['PATH', 'LD_LIBRARY_PATH', 'LANG', 'OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS']
                       if key in os.environ}
        environment.update({'HOME': '/tmp', 'TMPDIR': '/tmp', 'PYTHONNOUSERSITE': '1'})
        try:
            subprocess.run(command, check=True, timeout=remaining, env=environment)
        finally:
            if uploaded:
                Path('/tmp/deepdream-private-source.png').unlink(missing_ok=True)
        if time.time() >= deadline_at:
            raise TimeoutError('Attempt deadline passed')
        png = Path('/tmp/deepdream-output.png').read_bytes()
        receipt = json.loads(Path('/tmp/deepdream-receipt.json').read_text())
        # MODAL_IMAGE_ID on the original; the chart supplies the same shape derived
        # from the OCI image reference.
        receipt.update({'run_id': run_id, 'attempt_id': attempt_id,
                        'modal_image_id': os.environ.get('OLD_MODELS_IMAGE_ID') or os.environ['MODAL_IMAGE_ID'],
                        'policy_version': 'deepdream-upload-controls-v2' if parameters is not None
                        else 'uploaded-image-v1' if uploaded else 'fixed-source-only-v1',
                        'policy_allowed': True})
        destination = RESULTS_ROOT / attempt_id
        destination.mkdir(exist_ok=True, parents=True)
        (destination / 'image.png').write_bytes(png)
        (destination / 'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
        return {'attempt_id': attempt_id}
    finally:
        for path in private_paths: path.unlink(missing_ok=True)
