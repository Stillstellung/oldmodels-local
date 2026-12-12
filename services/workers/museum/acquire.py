"""Retrieve only the explicitly locked museum artifacts; never execute downloaded files."""
import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

HERE = Path(__file__).resolve().parent


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def acquire(root):
    locks = json.loads((HERE / 'artifact-lock.json').read_text())
    for name, model in locks.items():
        for item in model['files']:
            target = root / name / item['path']
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists() and target.stat().st_size == item['size'] and digest(target) == item['sha256']:
                continue
            url = 'https://huggingface.co/{}/resolve/{}/{}'.format(model['repo'], model['revision'], item['path'])
            temporary = target.with_suffix(target.suffix + '.partial')
            try:
                with urllib.request.urlopen(url, timeout=90) as response, temporary.open('wb') as output:
                    count = 0
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        count += len(chunk)
                        if count > item['size']:
                            raise ValueError('Artifact exceeds locked size')
                        output.write(chunk)
                if temporary.stat().st_size != item['size'] or digest(temporary) != item['sha256']:
                    raise ValueError('Artifact checksum mismatch: ' + name + '/' + item['path'])
                temporary.replace(target)
            finally:
                temporary.unlink(missing_ok=True)
        print(name + ': all checkpoint files match the lock')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=HERE / '.stage')
    acquire(parser.parse_args().root)
