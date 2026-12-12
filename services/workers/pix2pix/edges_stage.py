"""Bounded public-history download; full identity check before any parsing."""
import hashlib
import json
from pathlib import Path
import signal
import urllib.request


def stage(root='/opt/pix2pix-edges'):
    lock_path=Path('/opt/edges-lock.json')
    if not lock_path.exists():lock_path=Path(__file__).with_name('edges-lock.json')
    lock=json.loads(lock_path.read_text())
    root=Path(root);root.mkdir(parents=True,exist_ok=True)
    def expired(*_): raise TimeoutError('Pix2pix edge staging hard deadline')
    previous=signal.signal(signal.SIGALRM,expired);signal.alarm(300)
    try:
        for spec in lock['models'].values():
            path=root/spec['filename']
            if path.exists() and path.stat().st_size==spec['bytes'] and hashlib.sha256(path.read_bytes()).hexdigest()==spec['sha256']:continue
            partial=path.with_suffix('.partial');count=0;digest=hashlib.sha256()
            try:
                with urllib.request.urlopen(spec['url'],timeout=45) as response,partial.open('wb') as output:
                    while True:
                        chunk=response.read(1024*1024)
                        if not chunk:break
                        count+=len(chunk)
                        if count>spec['bytes']:raise ValueError('Export byte cap exceeded')
                        output.write(chunk);digest.update(chunk)
                if count!=spec['bytes'] or digest.hexdigest()!=spec['sha256']:raise ValueError('Export integrity failure')
                partial.replace(path)
            finally:
                if partial.exists():partial.unlink()
        (root/'integrity.json').write_text(json.dumps(lock,indent=2)+'\n')
    finally:
        signal.alarm(0);signal.signal(signal.SIGALRM,previous)
    return lock
