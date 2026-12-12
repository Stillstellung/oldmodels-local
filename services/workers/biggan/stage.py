"""Build-time fetch of the published BigGAN-deep-512 conversion.

This script did not exist. modal_runtime.py copies the checkpoint and its config
out of services/workers/.stage/biggan/, which is gitignored, and nothing
committed populated it, so a clean checkout could not build the image at all.
The URLs and digests were already pinned in artifact-lock.json; only the fetch
was missing.

Writes the two filenames the Modal recipe expects, so it serves that path as
well as the container build. Runtime inference remains offline, and runtime.py
re-verifies both digests before torch.load.
"""
import hashlib
import json
from pathlib import Path
import os
import sys
import tempfile
import time
import urllib.request

LOCK = json.loads(Path(__file__).with_name('artifact-lock.json').read_text())
#: (destination filename, url key, digest key, byte cap). The config has no
#: pinned size, so it gets a bound rather than an exact figure.
FILES = (('pytorch_model_512.bin', 'source_url', 'source_sha256', LOCK['source_bytes']),
         ('config_512.json', 'config_url', 'config_sha256', 65536))


def _fetch(url, destination, expected, cap, exact):
    if destination.is_symlink():
        raise ValueError('Destination cannot be a symlink')
    if destination.is_file() and hashlib.sha256(destination.read_bytes()).hexdigest() == expected:
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    handle, name = tempfile.mkstemp(prefix='biggan-download-', dir=destination.parent)
    try:
        digest = hashlib.sha256()
        size = 0
        with os.fdopen(handle, 'wb') as target, urllib.request.urlopen(url, timeout=60) as response:
            while True:
                if time.monotonic() - started > 900:
                    raise TimeoutError('BigGAN download deadline passed')
                chunk = response.read(256 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > cap:
                    raise ValueError('BigGAN artifact exceeds its bound')
                target.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != expected or (exact is not None and size != exact):
            raise ValueError('BigGAN artifact integrity mismatch: ' + destination.name)
        os.replace(name, destination)
        # mkstemp publishes 0600, so without this the artifact is readable only
        # by the user that staged it. The worker runs unprivileged and would
        # fail on a real request with EACCES.
        os.chmod(destination, 0o444)
    finally:
        Path(name).unlink(missing_ok=True)


def stage(destination=None):
    root = Path(destination) if destination else Path(__file__).resolve().parent.parent / '.stage/biggan'
    for filename, url_key, digest_key, cap in FILES:
        exact = LOCK['source_bytes'] if url_key == 'source_url' else None
        _fetch(LOCK[url_key], Path(root) / filename, LOCK[digest_key], cap, exact)
        print(filename + ': verified against artifact-lock.json')


if __name__ == '__main__':
    stage(sys.argv[1] if len(sys.argv) > 1 else None)
