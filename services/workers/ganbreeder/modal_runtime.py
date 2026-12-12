"""Offline original Ganbreeder generator and private output publication."""
import json
import math
import os
from pathlib import Path
import re
import shutil
import time
import modal

def stage_model():
    import hashlib
    import tarfile
    import urllib.request
    archive_path=Path('/tmp/ganbreeder.tar.gz')
    digest=hashlib.sha256();size=0
    with urllib.request.urlopen('https://www.kaggle.com/api/v1/models/deepmind/biggan/tensorFlow1/256/2/download',timeout=90) as response, archive_path.open('wb') as destination:
        while block:=response.read(1024*1024):
            size+=len(block)
            if size>613888650:raise ValueError('Checkpoint exceeds pinned size')
            digest.update(block);destination.write(block)
    if size!=613888650 or digest.hexdigest()!='a03c599cb4432b723cec332501e48818f8c5cdb2d185c634cf9571254a2ddf19':
        raise ValueError('Ganbreeder checkpoint download mismatch')
    root=Path('/models/ganbreeder');root.mkdir(parents=True,exist_ok=True)
    with tarfile.open(archive_path) as archive:
        for item in archive:
            if item.isdir():continue
            if not item.isfile() or item.name not in ('saved_model.pb','tfhub_module.pb','variables/variables.data-00000-of-00001','variables/variables.index'):
                raise ValueError('Unexpected Ganbreeder artifact')
            path=root/item.name;path.parent.mkdir(parents=True,exist_ok=True)
            with archive.extractfile(item) as source,path.open('wb') as destination:shutil.copyfileobj(source,destination)
    archive_path.unlink()

if modal.is_local():
    root=Path(__file__).resolve().parent
    image=(modal.Image.debian_slim(python_version='3.10')
        .pip_install('tensorflow-cpu==2.15.1','numpy==1.26.4','Pillow==11.3.0')
        .run_function(stage_model,timeout=240))
    for name in ('__init__.py','runtime.py','controls.py','artifact-lock.json','LICENSE.upstream'):
        image=image.add_local_file(str(root/name),'/opt/ganbreeder/'+name,copy=True)
    image=image.env({'PYTHONPATH':'/opt','OMP_NUM_THREADS':'2','TF_ENABLE_ONEDNN_OPTS':'0','TF_CPP_MIN_LOG_LEVEL':'2'})
else:image=None


def run_to_volume(parameters,seed,deadline_at,run_id,attempt_id,volume):
    from ganbreeder.runtime import synthesize
    started=time.monotonic()
    if any(type(v) is not str or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',v) for v in (run_id,attempt_id)):
        raise ValueError('Invalid run identity')
    if type(deadline_at) not in (int,float) or not math.isfinite(deadline_at) or not time.time()<deadline_at<=time.time()+180:
        raise ValueError('Invalid deadline')
    png,receipt=synthesize(parameters,seed,deadline_at-2)
    receipt.update(run_id=run_id,attempt_id=attempt_id,modal_image_id=os.environ.get('MODAL_IMAGE_ID'),total_function_seconds=time.monotonic()-started)
    if time.time()>=deadline_at:raise TimeoutError('Deadline before publication')
    destination=Path('/results')/attempt_id;destination.mkdir(exist_ok=False)
    try:
        (destination/'image.png').write_bytes(png)
        (destination/'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
    except BaseException:
        shutil.rmtree(destination,ignore_errors=True)
        raise
    return {'attempt_id':attempt_id}
