"""Public author artifacts only; bounded acquisition, full SHA gate, no deserialization.

stage() is the hosted recipe: one build step that fetches the pinned source trees
and the 1.33 GB of weights into one image. stage_sources() is the same thing
minus the weights, for a deployment that mounts a weight archive it already has.
The two must not drift, so the source half is one function called by both.
"""
from pathlib import Path
import hashlib
import json
import subprocess
import time
import urllib.request


def stage_git(root, lock, end):
    for dirname, section in [('VQGAN-CLIP','orchestration'),('CLIP','clip_code'),('taming-transformers','taming_transformers')]:
        item = lock[section]
        target = root / dirname
        target.mkdir(exist_ok=True)
        commands = [['git','init','-q',str(target)], ['git','-C',str(target),'remote','add','origin',item['repo']], ['git','-C',str(target),'fetch','--depth=1','origin',item['revision']], ['git','-C',str(target),'checkout','-q','FETCH_HEAD']]
        if not (target / '.git').exists():
            for cmd in commands:
                subprocess.run(cmd, check=True, timeout=max(1,end-time.monotonic()), stdout=subprocess.DEVNULL)
        got = subprocess.check_output(['git','-C',str(target),'rev-parse','HEAD'],text=True).strip()
        if got != item['revision']:
            raise ValueError('Source revision mismatch')
        # Read-only Git metadata must be inspectable from isolated uid 65534.
        subprocess.run(['git','config','--system','--add','safe.directory',str(target)],check=True)


def stage_sources(root='/opt/vqgan', lock_path='/opt/vqgan-worker/artifacts.lock.json'):
    """Sources and the integrity record, for an image whose weights arrive as a
    mount rather than a download.

    The two weight directories are created empty and are mount points. They have
    to sit under the same root as the sources because runtime.py resolves every
    artifact relative to the stage root and refuses anything outside it, which is
    also why this cannot be done with symlinks into the archive.

    The integrity record carries the hashes from the lock rather than hashes of
    files that are not here yet. That costs nothing: runtime.py re-reads every
    artifact and compares it against both this file and the lock before any
    deserialization, so a wrong file still cannot load.
    """
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    lock = json.loads(Path(lock_path).read_text())
    stage_git(root, lock, time.monotonic() + 600)
    vq = lock['weights']['vqgan_imagenet_f16_16384']
    clip = lock['weights']['clip_vit_b_32']
    inventory = [{'path': 'checkpoints/' + vq['staged_yaml_name'], 'sha256': vq['sha256_yaml_local']},
                 {'path': 'checkpoints/' + vq['staged_ckpt_name'], 'sha256': vq['sha256_ckpt_local']},
                 {'path': 'clip_weights/' + clip['staged_name'], 'sha256': clip['sha256']}]
    for entry in inventory:
        (root / entry['path']).parent.mkdir(parents=True, exist_ok=True)
    (root/'integrity.json').write_text(json.dumps({'inventory':inventory},indent=2)+'\n')
    return inventory


def stage(root='/opt/vqgan', lock_path='/opt/vqgan-worker/artifacts.lock.json'):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    lock = json.loads(Path(lock_path).read_text())
    end = time.monotonic() + 600
    total = 0
    inventory = []
    stage_git(root, lock, end)
    vq = lock['weights']['vqgan_imagenet_f16_16384']
    clip = lock['weights']['clip_vit_b_32']
    for rel,url,digest,limit in [
        ('checkpoints/'+vq['staged_yaml_name'],vq['yaml_url'],vq['sha256_yaml_local'],1_048_576),
        ('checkpoints/'+vq['staged_ckpt_name'],vq['ckpt_mirror_url'],vq['sha256_ckpt_local'],1_200_000_000),
        ('clip_weights/'+clip['staged_name'],clip['url'],clip['sha256'],400_000_000)]:
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix('.download')
        if not target.exists():
            print('Fetching public artifact: '+rel, flush=True)
            h=hashlib.sha256(); size=0
            try:
                with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'OldModels/1.0'}),timeout=25) as response, tmp.open('wb') as out:
                    while chunk := response.read(4*1024*1024):
                        size += len(chunk); total += len(chunk)
                        if size > limit or total > 1_600_000_000 or time.monotonic() >= end:
                            raise TimeoutError('Artifact acquisition bound exceeded')
                        h.update(chunk); out.write(chunk)
                        if size // 100_000_000 != (size-len(chunk)) // 100_000_000:
                            print('Artifact bytes acquired: '+rel+' '+str(size),flush=True)
                if h.hexdigest() != digest:
                    raise ValueError('Author artifact hash mismatch')
                tmp.replace(target)
            finally:
                tmp.unlink(missing_ok=True)
        h=hashlib.sha256()
        with target.open('rb') as inp:
            while chunk := inp.read(8*1024*1024): h.update(chunk)
        if h.hexdigest()!=digest or target.stat().st_size > limit:
            raise ValueError('Staged artifact integrity failed')
        print('Verified public artifact: '+rel+' ('+str(target.stat().st_size)+' bytes)', flush=True)
        inventory.append({'path':rel,'sha256':digest,'bytes':target.stat().st_size})
    (root/'integrity.json').write_text(json.dumps({'inventory':inventory},indent=2)+'\n')
    return inventory
