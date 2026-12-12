"""Build-time fetch only. Runtime inference remains offline and hash-pinned."""
import hashlib
import json
from pathlib import Path
import os
import sys
import tempfile
import time
import urllib.request

LOCK=json.loads(Path(__file__).with_name('artifact-lock.json').read_text())

def stage(destination):
    destination=Path(destination)
    if destination.is_symlink():raise ValueError('Checkpoint destination cannot be a symlink')
    if destination.is_file() and destination.stat().st_size==LOCK['bytes'] and hashlib.sha256(destination.read_bytes()).hexdigest()==LOCK['sha256']:
        return
    destination.parent.mkdir(parents=True,exist_ok=True)
    started=time.monotonic()
    fd,name=tempfile.mkstemp(prefix='vae-download-',dir=destination.parent)
    try:
        digest=hashlib.sha256();size=0
        with os.fdopen(fd,'wb') as target, urllib.request.urlopen(LOCK['url'],timeout=30) as response:
            while True:
                if time.monotonic()-started>90:raise TimeoutError('VAE checkpoint download deadline passed')
                chunk=response.read(256*1024)
                if not chunk:break
                size+=len(chunk)
                if size>LOCK['bytes']:raise ValueError('VAE checkpoint exceeds pinned size')
                target.write(chunk);digest.update(chunk)
        if size!=LOCK['bytes'] or digest.hexdigest()!=LOCK['sha256']:raise ValueError('VAE checkpoint integrity mismatch')
        os.replace(name,destination)
    finally:
        Path(name).unlink(missing_ok=True)

if __name__=='__main__':
    if len(sys.argv)!=2:raise SystemExit('Usage: python stage.py DESTINATION')
    stage(sys.argv[1])
