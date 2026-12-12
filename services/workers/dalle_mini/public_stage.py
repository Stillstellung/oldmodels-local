"""Fetch only immutable public author assets into a build layer; exact bounds."""
import hashlib
import json
from pathlib import Path
import time
import urllib.request


def verify(root):
    inventory = json.loads(Path(__file__).with_name('artifact-files.json').read_text())['artifacts']
    for entry in inventory:
        path = Path(root) / entry['path']
        if path.is_symlink() or not path.is_file() or path.stat().st_size != entry['bytes']:
            raise ValueError('Missing or invalid public artifact: ' + entry['path'])
        digest = hashlib.sha256()
        with path.open('rb') as source:
            while chunk := source.read(8 * 1024 * 1024): digest.update(chunk)
        if digest.hexdigest() != entry['sha256']:
            raise ValueError('Public artifact hash mismatch: ' + entry['path'])
    return inventory


def stage(root):
    root = Path(root)
    for entry in json.loads(Path(__file__).with_name('artifact-files.json').read_text())['artifacts']:
        destination = root / entry['path']
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists(): continue
        temporary = destination.with_suffix(destination.suffix + '.partial')
        digest = hashlib.sha256(); size = 0; deadline = time.monotonic() + 300
        try:
            with urllib.request.urlopen(entry['url'], timeout=90) as response, temporary.open('xb') as output:
                if not response.geturl().startswith('https://'): raise ValueError('Insecure artifact redirect')
                while chunk := response.read(8 * 1024 * 1024):
                    size += len(chunk)
                    if size > entry['bytes'] or time.monotonic() > deadline: raise ValueError('Artifact bound exceeded')
                    digest.update(chunk); output.write(chunk)
            if size != entry['bytes'] or digest.hexdigest() != entry['sha256']: raise ValueError('Artifact integrity failed')
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
        print('Verified public artifact:', entry['path'], size, flush=True)
    verify(root)


if __name__ == '__main__':
    stage('/opt/models/dalle-mini')
