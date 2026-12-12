import re
import time
import hashlib
from pathlib import Path

def valid_digest(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9a-f]{64}', value):
        raise ValueError('Expected an explicitly accepted lowercase SHA-256 digest')
    return value


def verify_file(path, expected_size, expected_sha, deadline=None):
    valid_digest(expected_sha)
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size != expected_size:
        raise ValueError(f'Invalid regular artifact or size: {path.name}')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while chunk := stream.read(8 * 1024 * 1024):
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError('Artifact verification deadline exceeded')
            digest.update(chunk)
    if digest.hexdigest() != expected_sha:
        raise ValueError(f'Artifact SHA-256 mismatch: {path.name}')
    return {'bytes': expected_size, 'sha256': expected_sha}

