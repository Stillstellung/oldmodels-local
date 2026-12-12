"""Bounded publisher-only staging. Does not deserialize the model."""
import hashlib
import json
import os
from pathlib import Path
import tarfile
import time
import urllib.parse
import urllib.request

CODE_REVISION = '1e0d5c781384ef12b50ef20a62fee5d78b38e88f'
CODE_SHA256 = '587bd2f505420df227fa2f759b88054c759a638dbc77a134b00d8784b22b8183'
CODE_BYTES = 1715083
WEIGHTS_SHA256 = 'f277a43711447812d809b2fdd7748b945cfd7bdcd391d66e557a68d590309aab'
WEIGHTS_BYTES = 324733157
WEIGHTS_URL = 'https://drive.usercontent.google.com/download?id=1MEGjdvVpUsu1jB4zrXZN7Y4kBBOzizDQ&export=download&confirm=t'


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(4 * 1024 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest()


def download(url, destination, expected_size, expected_sha, allowed_host):
    if destination.exists() and destination.stat().st_size == expected_size and digest(destination) == expected_sha:
        return
    partial = destination.with_suffix(destination.suffix + '.partial')
    started = time.monotonic()
    sha, size = hashlib.sha256(), 0
    try:
        request = urllib.request.Request(url, headers={'Range': 'bytes=0-'})
        with urllib.request.urlopen(request, timeout=30) as response, partial.open('wb') as output:
            if urllib.parse.urlparse(response.url).hostname != allowed_host:
                raise RuntimeError('Publisher download changed host')
            for chunk in iter(lambda: response.read(4 * 1024 * 1024), b''):
                size += len(chunk)
                if size > expected_size or time.monotonic() - started > 180:
                    raise RuntimeError('Artifact download bound exceeded')
                sha.update(chunk)
                output.write(chunk)
        if size != expected_size or sha.hexdigest() != expected_sha:
            raise RuntimeError('Artifact integrity mismatch')
        os.replace(str(partial), str(destination))
    finally:
        if partial.exists():
            partial.unlink()


def stage_sources(root):
    root.mkdir(parents=True, exist_ok=True)
    source = root / 'source.tar.gz'
    download('https://codeload.github.com/NVlabs/stylegan/tar.gz/' + CODE_REVISION,
             source, CODE_BYTES, CODE_SHA256, 'codeload.github.com')
    code = root / 'code'
    code.mkdir(exist_ok=True)
    prefix = 'stylegan-' + CODE_REVISION + '/'
    expanded = 0
    with tarfile.open(str(source), 'r:gz') as archive:
        for member in archive.getmembers():
            if member.name == prefix.rstrip('/') and member.isdir():
                continue
            if not member.name.startswith(prefix):
                raise RuntimeError('Unexpected source archive path')
            relative = Path(member.name[len(prefix):])
            if relative.is_absolute() or '..' in relative.parts or member.issym() or member.islnk():
                raise RuntimeError('Unsafe source archive member')
            target = code / relative
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                expanded += member.size
                if expanded > 8 * 1024 * 1024:
                    raise RuntimeError('Source archive expansion limit exceeded')
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as data, target.open('wb') as output:
                    output.write(data.read())
            else:
                raise RuntimeError('Unsupported source archive member')


def stage(root):
    stage_sources(root)
    checkpoint = root / 'ffhq.pkl'
    download(WEIGHTS_URL, checkpoint, WEIGHTS_BYTES, WEIGHTS_SHA256, 'drive.usercontent.google.com')
    inventory = {
        'code_revision': CODE_REVISION, 'code_archive_sha256': CODE_SHA256,
        'weights_sha256': WEIGHTS_SHA256, 'weights_bytes': WEIGHTS_BYTES,
        'source_url': WEIGHTS_URL, 'publisher_sha256': None,
        'integrity_basis': 'locally measured author-linked artifact; not a published digest',
    }
    (root / 'inventory.json').write_text(json.dumps(inventory, indent=2) + '\n')
    return inventory


if __name__ == '__main__':
    print(json.dumps(stage(Path('/opt/stylegan')), sort_keys=True))
