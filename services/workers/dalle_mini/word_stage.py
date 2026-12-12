"""Original Mini's required word-frequency asset; immutable offline routing."""
import hashlib
from pathlib import Path
import time
import urllib.request

REVISION='b379105618f722c8b215efb98c6b0b58e2cf9ea2'
NAME='enwiki-words-frequency.txt'
SIZE=34196068
SHA256='26bc86b265dacb1f3974fc5aec5fd2523319a2a5207c6ff5c3c602a0f146574b'
PATH=Path('/opt/models/dalle-mini/dalle-mini')/REVISION/NAME
URL=f'https://huggingface.co/dalle-mini/dalle-mini/resolve/{REVISION}/{NAME}'


def verify():
    if PATH.is_symlink() or not PATH.is_file() or PATH.stat().st_size!=SIZE:
        raise ValueError('Missing pinned Mini word-frequency asset')
    digest=hashlib.sha256(PATH.read_bytes()).hexdigest()
    if digest!=SHA256: raise ValueError('Mini word-frequency hash mismatch')
    return {'path':str(PATH),'bytes':SIZE,'sha256':digest,'url':URL}


def stage():
    if PATH.exists(): return verify()
    partial=PATH.with_suffix('.partial'); start=time.monotonic(); length=0; digest=hashlib.sha256()
    try:
        with urllib.request.urlopen(URL,timeout=60) as response, partial.open('xb') as out:
            if not response.geturl().startswith('https://'): raise ValueError('Insecure artifact redirect')
            while chunk:=response.read(1024*1024):
                length+=len(chunk)
                if length>SIZE or time.monotonic()-start>120: raise ValueError('Word-frequency download bound exceeded')
                digest.update(chunk); out.write(chunk)
        if length!=SIZE or digest.hexdigest()!=SHA256: raise ValueError('Word-frequency integrity failed')
        partial.replace(PATH)
    finally: partial.unlink(missing_ok=True)
    return verify()


if __name__=='__main__': print(stage())
