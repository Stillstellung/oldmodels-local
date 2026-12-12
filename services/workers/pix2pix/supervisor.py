"""Credential-free child process and hard 60-second execution boundary."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from .runner import validate_request


def run_private(request, stage_dir, *, deny_local_network=False, source_dir=None, source_bytes=None):
    validate_request(request)
    with tempfile.TemporaryDirectory(prefix='pix2pix-') as work:
        directory = Path(work)
        request_file = directory / 'request.json'
        request_file.write_text(json.dumps(request))
        output = directory / 'out'
        environment = {key: os.environ[key] for key in ['PATH', 'LD_LIBRARY_PATH', 'LANG'] if key in os.environ}
        environment.update({'HOME': work, 'TMPDIR': work, 'PYTHONPATH': os.pathsep.join(sys.path),
            'PYTHONDONTWRITEBYTECODE': '1', 'CUDA_VISIBLE_DEVICES': '', 'OMP_NUM_THREADS': '2',
            'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1'})
        if source_dir is not None: environment['PIX2PIX_SOURCE_DIR'] = str(source_dir)
        if source_bytes is not None:
            import hashlib
            if not isinstance(source_bytes, bytes) or len(source_bytes) > 1024 * 1024 or hashlib.sha256(source_bytes).hexdigest() != request.get('source_image_sha256'): raise ValueError('Private map integrity mismatch')
            private_source = directory / 'source.png'
            private_source.write_bytes(source_bytes)
            environment['PIX2PIX_PRIVATE_SOURCE'] = str(private_source)
        command = [sys.executable, str(Path(__file__).with_name('runner.py')), str(request_file), str(stage_dir), str(output)]
        if deny_local_network:
            if sys.platform != 'darwin': raise ValueError('Local network sandbox is macOS only')
            command = ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)(deny network*)'] + command
        remaining = min(60, request['deadline_at'] - time.time() - 2)
        if remaining <= 0: raise TimeoutError('Deadline before spawn')
        subprocess.run(command, cwd=work, env=environment, check=True, timeout=remaining)
        if time.time() >= request['deadline_at']: raise TimeoutError('Deadline before reading output')
        image = output / 'image.png'; receipt = output / 'receipt.json'
        if image.stat().st_size > 1024 * 1024 or receipt.stat().st_size > 65536: raise ValueError('Oversized output')
        return image.read_bytes(), json.loads(receipt.read_text())
