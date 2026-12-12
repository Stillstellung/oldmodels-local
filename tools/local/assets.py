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
NATIVE_MEDIA = MEDIA - {'cogvideo'}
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
    present=dest.is_file()
    if present:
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
        pending=None
        try:
            if not present:
                dest.parent.mkdir(parents=True,exist_ok=True)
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

def format_size(size):
    if not size:
        return '0 MiB'
    if size < 2**20:
        return f'{size/1024:.1f} KiB'
    if size < 2**30:
        return f'{size/2**20:.1f} MiB'
    return f'{size/2**30:.2f} GiB'


def storage_for(path):
    # A new --home can be on a different volume from the source checkout.
    while not path.exists():
        path = path.parent
    return path


def needs_import(entry):
    return urlsplit(entry.get('url') or '').scheme != 'https'


def selected_files(model, manual_only):
    return [entry for entry in files_for(model) if not manual_only or needs_import(entry)]


def check_local_file(entry, folder, location, check_hash):
    key = entry['path']
    path = relative(folder, key)
    if not path.is_file():
        return f'Missing file in {location}: {key}'
    actual = path.stat().st_size
    limit = entry.get('bytes') or entry['maximum_bytes']
    if not actual or actual > limit or (entry.get('bytes') and actual != limit):
        return f'Unexpected size for {key} in {location}. Check the file and move any bad copy aside.'
    if check_hash:
        try:
            transfer(entry, folder, verify=True)
        except (ValueError, OSError):
            return f'Cannot verify {key} in {location}. Check readability and SHA-256.'


def download_plan(models, home, *, detail=False, mirror=None, source=None, manual_only=False):
    """Check paths and sizes before transfer. Explicit offline import previews also verify hashes."""
    seen = set()
    total = remaining = manual = 0
    disks = {}
    problems = []
    for model in sorted(models):
        root = ROOT if model == 'musicvae' else home/'models'
        entries = selected_files(model, manual_only)
        if manual_only and not entries:
            continue
        if detail:
            size = sum(e.get('bytes') or e['maximum_bytes'] for e in entries)
            unit = 'file' if len(entries) == 1 else 'files'
            print(f'{model}: {len(entries)} {unit}, up to {format_size(size)}')
        for entry in entries:
            key = entry['path']
            dest = relative(root, key)
            if dest in seen:
                continue
            seen.add(dest)
            size = entry.get('bytes') or entry['maximum_bytes']
            total += size
            cached = dest.exists()
            if cached or source:
                location = 'cache' if cached else 'source'
                check_hash = detail and manual_only and source is not None
                issue = check_local_file(entry, root if cached else source, location, check_hash)
                if issue:
                    problems.append(issue)
                elif detail and (source or needs_import(entry)):
                    status = 'SHA-256 verified' if check_hash else 'size checked'
                    print(f'  {location} ({status}): {key}')
                if cached:
                    continue
            remaining += size
            disk = storage_for(dest.parent)
            device = disk.stat().st_dev
            if device not in disks:
                disks[device] = [0, shutil.disk_usage(disk).free]
            disks[device][0] += size
            if not source and not mirror and needs_import(entry):
                manual += 1
                if detail:
                    print('  missing manual import:', key)
    print(f'Model files: {len(seen)} unique, up to {format_size(total)}. Still needed: up to {format_size(remaining)}.')
    if manual_only and not seen:
        raise ValueError('No manual files for this selection. Use --docker --all --manual-only --plan to list all four models.')
    if manual:
        problems.append(f'Files needing manual import: {manual}. Use --manual-only --from with an authorized copy. See docs/old-models-local.md#manual-imports.')
    for needed, free in disks.values():
        if needed > free:
            problems.append(f'Allow {format_size(needed)} for missing files on a volume with {format_size(free)} free.')
    return problems


def prepare(name,home,source=None,mirror=None,verify=False,manual_only=False):
    root=ROOT if name=='musicvae' else home/'models'
    entries=selected_files(name, manual_only)
    if manual_only and not entries: return
    if not entries and name not in {'efros-leung','image-quilting'}:
        raise ValueError('No verified manifest for '+name)
    needed=sum((e.get('bytes') or e['maximum_bytes']) for e in entries if not relative(root,e['path']).is_file())
    if not verify and needed>shutil.disk_usage(storage_for(root)).free: raise ValueError('Not enough space for '+name)
    for e in entries:
        transfer(e,root,source,mirror,verify)
    unit = 'file' if len(entries) == 1 else 'files'
    if manual_only: unit = 'manual ' + unit
    print(f"{name}: verified {len(entries)} {unit}")
