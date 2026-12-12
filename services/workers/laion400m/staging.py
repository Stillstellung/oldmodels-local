"""CPU-only staging. Downloading the 6.15 GB checkpoint requires explicit opt-in.

The author host publishes no SHA-256. Acquisition produces an untrusted inventory;
prepare requires a separately supplied, explicitly accepted digest before loading.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import time
import urllib.request
import uuid

CODE_REV = 'a506df5756472e2ebaf9078affdde2c4f1502cd4'
TAMING_REV = '3ba01b241669f5ade541ce990f7650a3b8f65318'
CLIP_REV = 'd05afc436d78f1c48dc0dbf8e5980a9d471f35f6'
BERT_REV = '86b5e0934494bd15c9632b12f734a8a67f723594'
CHECKPOINT_URL = 'https://ommer-lab.com/files/latent-diffusion/nitro/txt2img-f8-large/model.ckpt'
CHECKPOINT_BYTES = 6152314307
CONFIG_SHA = '14eeb9329239e011c2b7c8617142c90381807d8044771b3708cb965b413fae03'
CONFIG_URL = f'https://raw.githubusercontent.com/CompVis/latent-diffusion/{CODE_REV}/configs/latent-diffusion/txt2img-1p4B-eval.yaml'
SMALL_FILES = [
    ('config.yaml', CONFIG_URL, 1614, CONFIG_SHA),
    ('bert/vocab.txt', f'https://huggingface.co/google-bert/bert-base-uncased/resolve/{BERT_REV}/vocab.txt', 231508, '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3'),
    ('bert/tokenizer.json', f'https://huggingface.co/google-bert/bert-base-uncased/resolve/{BERT_REV}/tokenizer.json', 466062, 'ce64fce797c24f68df90b40a3f74f579b336a493db14bd583fd520ea0d8c9a98'),
    ('bert/tokenizer_config.json', f'https://huggingface.co/google-bert/bert-base-uncased/resolve/{BERT_REV}/tokenizer_config.json', 48, 'a025160ef0431f1a392f6f050c1310f4c5d9fb6f275932dbccba73c4d214bf10'),
]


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


def download(url, destination, expected_size, expected_sha=None, timeout_seconds=900, read_timeout_seconds=30):
    """Bounded, atomic download; unverified checkpoint is never deserialized here."""
    if not 1 <= read_timeout_seconds <= 120:
        raise ValueError('Read timeout must be1–120seconds')
    if not url.startswith('https://'):
        raise ValueError('HTTPS required')
    if expected_sha is not None:
        valid_digest(expected_sha)
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError('Refusing to overwrite an existing artifact')
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + f'.{uuid.uuid4().hex}.partial')
    digest, count = hashlib.sha256(), 0
    deadline = time.monotonic() + timeout_seconds
    try:
        with temporary.open('xb') as output, urllib.request.urlopen(url, timeout=read_timeout_seconds) as response:
            final_url = response.geturl()
            if final_url.split(':', 1)[0] != 'https':
                raise ValueError('Refusing insecure redirect')
            announced = response.headers.get('Content-Length')
            if announced is not None and int(announced) != expected_size:
                raise ValueError('Publisher byte count changed; review the artifact first')
            while chunk := response.read(8 * 1024 * 1024):
                if time.monotonic() >= deadline:
                    raise TimeoutError('Download deadline exceeded')
                count += len(chunk)
                if count > expected_size:
                    raise ValueError('Artifact exceeds byte cap')
                digest.update(chunk); output.write(chunk)
            if count != expected_size or (expected_sha is not None and digest.hexdigest() != expected_sha):
                raise ValueError('Artifact integrity mismatch')
            output.flush(); os.fsync(output.fileno())
        temporary.replace(destination)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return {'url': url, 'final_url': final_url, 'bytes': count, 'sha256': digest.hexdigest(), 'publisher_sha256': None if expected_sha is None else expected_sha}


def prepare(root, accepted_sha):
    root = Path(root)
    valid_digest(accepted_sha)
    checkpoint = verify_file(root / 'model.ckpt', CHECKPOINT_BYTES, accepted_sha)
    inventory = [{'path': 'model.ckpt', 'url': CHECKPOINT_URL, **checkpoint, 'hash_basis': 'operator-accepted hash of author-host bytes; no publisher SHA-256 available'}]
    for name, url, size, digest in SMALL_FILES:
        target = root / name
        if not target.exists():
            download(url, target, size, digest, timeout_seconds=120)
        inventory.append({'path': name, 'url': url, **verify_file(target, size, digest)})
    manifest = {'model_id': 'laion400m-ldm', 'code_revision': CODE_REV, 'bert_tokenizer_revision': BERT_REV, 'checkpoint_sha256': accepted_sha, 'artifacts': inventory}
    (root / 'integrity.json').write_text(json.dumps(manifest, indent=2) + '\n')
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    acquire = sub.add_parser('acquire')
    acquire.add_argument('--root', type=Path, required=True)
    acquire.add_argument('--allow-checkpoint-download', action='store_true')
    acquire.add_argument('--read-timeout', type=int, choices=[30,120], default=30)
    prepared = sub.add_parser('prepare')
    prepared.add_argument('--root', type=Path, required=True)
    prepared.add_argument('--accepted-sha256', required=True)
    args = parser.parse_args()
    if args.command == 'acquire':
        if not args.allow_checkpoint_download:
            parser.error('Checkpoint acquisition requires --allow-checkpoint-download (6,152,314,307 bytes); no inference is performed')
        args.root.mkdir(parents=True, exist_ok=True)
        record = download(CHECKPOINT_URL, args.root / 'model.ckpt', CHECKPOINT_BYTES, read_timeout_seconds=args.read_timeout)
        record['status'] = 'quarantined; explicit hash acceptance required before pickle loading'
        (args.root / 'acquisition.json').write_text(json.dumps(record, indent=2) + '\n')
        print(json.dumps(record, indent=2))
    else:
        print(json.dumps(prepare(args.root, args.accepted_sha256), indent=2))


if __name__ == '__main__':
    main()
