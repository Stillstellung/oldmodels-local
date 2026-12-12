"""Build-time fetch of the pinned source checkpoint only.

The file runtime.py actually loads is decoder.npz, which upstream never
published: it is derived from this checkpoint by export_checkpoint.py under the
tensorflow pinned in artifact-lock.json. The derivation is byte-reproducible, so
fetching this file and re-running the exporter yields exactly the decoder.npz
hash recorded in the lock. That is the whole provenance chain for DRAW, and
without this script the chain had no committed beginning.

Runtime inference remains offline and hash-pinned.
"""
import hashlib
import json
from pathlib import Path
import os
import sys
import tempfile
import time
import urllib.request

LOCK=json.loads(Path(__file__).with_name('artifact-lock.json').read_text())['source_checkpoint']

def stage(destination):
    destination=Path(destination)
    if destination.is_symlink():raise ValueError('Checkpoint destination cannot be a symlink')
    if destination.is_file() and destination.stat().st_size==LOCK['bytes'] and hashlib.sha256(destination.read_bytes()).hexdigest()==LOCK['sha256']:
        return
    destination.parent.mkdir(parents=True,exist_ok=True)
    started=time.monotonic()
    fd,name=tempfile.mkstemp(prefix='draw-download-',dir=destination.parent)
    try:
        digest=hashlib.sha256();size=0
        with os.fdopen(fd,'wb') as target, urllib.request.urlopen(LOCK['url'],timeout=30) as response:
            while True:
                if time.monotonic()-started>120:raise TimeoutError('DRAW checkpoint download deadline passed')
                chunk=response.read(256*1024)
                if not chunk:break
                size+=len(chunk)
                if size>LOCK['bytes']:raise ValueError('DRAW checkpoint exceeds pinned size')
                target.write(chunk);digest.update(chunk)
        if size!=LOCK['bytes'] or digest.hexdigest()!=LOCK['sha256']:raise ValueError('DRAW checkpoint integrity mismatch')
        os.replace(name,destination)
    finally:
        Path(name).unlink(missing_ok=True)

if __name__=='__main__':
    if len(sys.argv)!=2:raise SystemExit('Usage: python stage.py DESTINATION')
    stage(sys.argv[1])
