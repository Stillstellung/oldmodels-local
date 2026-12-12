"""Deterministic downloads and offline imports. Never replace an existing bad copy."""
from __future__ import annotations

from pathlib import Path
from urllib.parse import quote, urlsplit
from urllib.request import urlopen
import hashlib
import json
import os
import shutil
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/archive'))
from fetch_models import manifest_for

def read(path):
    return json.loads((ROOT / path).read_text())

MEDIA = set(read('services/workers/media-presets.json')['models']) | {'musicvae'}
IMAGES = set(read('services/k8s/control/catalog.json')['models'])

def files_for(name):
    if name in IMAGES:
        yield from manifest_for([name])['entries']
        return
    if name == 'musicvae':
        yield from read('config/audio-assets.json')['files']
        return
    if name in ('vits','riffusion'):
        lock = read('services/workers/audio/artifact-lock.json')[name]
        if name == 'vits':
            yield dict(lock['weights'],path='media/vits/pretrained_ljs.pth')
        else:
            for f in lock['files']:
                yield dict(f,path='media/riffusion/'+f['path'])
        return
    if name in ('audioldm','musicgen'):
        lock = read('config/audio-extra-artifact-lock.json')
        support = 't5-base' if name=='musicgen' else 'roberta-base'
        for f in lock['files']:
            if f['path'].split('/')[0] in (name,support):
                entry=dict(f,path='media/extra/'+f['path'])
                if f['path']=='audioldm/audioldm-s-full.ckpt':
                    # Publisher's identical checkpoint. Preserve the original lock and receipt hash.
                    entry['url']='https://huggingface.co/haoheliu/AudioLDM-S-Full/resolve/dc73aa7dec768f16c8346f352d4569ce282e390a/audioldm-s-full'
                yield entry
        return
    if name in ('text2video-zero','modelscope'):
        lock = 'video-modelscope-lock' if name=='modelscope' else 'video-artifact-lock'
        base = read('config/'+lock+'.json')['base']
        for f in base['files']:
            url = 'https://huggingface.co/{}/resolve/{}/{}'.format(base['repo'],base['revision'],quote(f['path']))
            yield dict(f,path='media/'+name+'/'+f['path'],bytes=f['size'],url=url)
        return
    if name=='cogvideo':
        lock = read('config/video-cogvideo-lock.json')
        yield dict(path='media/cogvideo/accession.json',sha256=lock['accession_sha256'],maximum_bytes=1048576)
        for f in lock['preserved_files']:
            yield dict(f,path='media/cogvideo/'+f['path'],bytes=f['size'])
        return
    raise ValueError('Unknown model')

def relative(root, key):
    path = (root / key).resolve()
    if not path.is_relative_to(root.resolve()) or path==root.resolve():
        raise ValueError('Unsafe model path')
    return path

def transfer(entry,root,source=None,mirror=None,verify=False):
    key=entry['path']
    dest=relative(root,key)
    length=entry.get('bytes')
    limit=length or entry.get('maximum_bytes')
    if not limit or not entry.get('sha256'):
        raise ValueError('Missing artifact pin for '+key)
    if dest.is_file():
        origin=dest.open('rb')
    elif verify:
        raise ValueError('Missing '+key)
    elif source:
        origin=relative(source,key).open('rb')
    else:
        url=mirror.rstrip('/')+'/'+quote(key) if mirror else entry.get('url')
        if not url or urlsplit(url).scheme!='https':
            raise ValueError('Use --from with a verified copy of '+key)
        origin=urlopen(url,timeout=45)
    with origin:
        present=dest.is_file()
        dest.parent.mkdir(parents=True,exist_ok=True)
        pending=None
        try:
            if not present:
                pending=tempfile.NamedTemporaryFile(dir=dest.parent,delete=False)
            check=hashlib.sha256()
            size=0
            while True:
                chunk=origin.read(1024*1024)
                if not chunk: break
                size+=len(chunk)
                if size>limit: raise ValueError('Oversize model file '+key)
                check.update(chunk)
                if pending: pending.write(chunk)
            if check.hexdigest()!=entry['sha256'] or (length and size!=length):
                raise ValueError('Checksum or length mismatch for '+key)
            if pending:
                pending.close()
                os.chmod(pending.name,0o644)
                os.link(pending.name,dest)
        finally:
            if pending:
                pending.close()
                Path(pending.name).unlink(missing_ok=True)
    return size

def prepare(name,home,source=None,mirror=None,verify=False,plan=False):
    root=ROOT if name=='musicvae' else home/'models'
    entries=list(files_for(name))
    if not entries and name not in {'efros-leung','image-quilting'}:
        raise ValueError('No verified manifest for '+name)
    if plan:
        total=sum(e.get('bytes') or e.get('maximum_bytes') or 0 for e in entries)
        print(f"{name}: {len(entries)} files, up to {total/2**30:.2f} GiB")
        for e in entries:
            if urlsplit(e.get('url') or '').scheme!='https': print('  manual import:',e['path'])
        return
    needed=sum((e.get('bytes') or e['maximum_bytes']) for e in entries if not relative(root,e['path']).is_file())
    if not verify and needed>shutil.disk_usage(home).free: raise ValueError('Not enough space for '+name)
    for e in entries:
        transfer(e,root,source,mirror,verify)
    print(f"{name}: verified {len(entries)} files")
