"""Stdlib integrity gates, executed before importing historical ML code."""
import hashlib
import json
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def verify_file(path, byte_size, sha256, deadline):
    path = Path(path)
    if not path.is_file() or path.stat().st_size != byte_size:
        raise ValueError('Artifact missing or byte size mismatch: ' + path.name)
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while chunk := stream.read(4 * 1024 * 1024):
            if time.monotonic() >= deadline:
                raise TimeoutError('Artifact verification deadline exceeded')
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual != sha256:
        raise ValueError('Artifact SHA256 mismatch: ' + path.name)
    return {'sha256': actual, 'byte_size': byte_size}


def verify_code(deadline=None):
    deadline = deadline or time.monotonic() + 30
    lock = json.loads((ROOT / 'code-lock.json').read_text())
    if not lock['files']:
        raise ValueError('Missing code inventory')
    for entry in lock['files']:
        path = ROOT / entry['path']
        path.resolve().relative_to(ROOT)
        verify_file(path, entry['bytes'], entry['sha256'], deadline)
    return hashlib.sha256((ROOT / 'code-lock.json').read_bytes()).hexdigest()


def verify_weights(root, deadline):
    result = []
    for entry in json.loads((ROOT / 'artifact-lock.json').read_text())['artifacts']:
        result.append({'id': entry['id'], 'path': entry['filename'],
                       **verify_file(Path(root) / entry['filename'], entry['bytes'], entry['expected_sha256'], deadline)})
    if len(result) != 5:
        raise ValueError('Incomplete weight inventory')
    return result
