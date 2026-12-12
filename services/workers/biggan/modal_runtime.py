"""Pinned offline CPU image and durable BigGAN result publication."""
import json
import math
import os
from pathlib import Path
import re
import shutil
import time
import modal

if modal.is_local():
    root=Path(__file__).resolve().parent
    stage=root.parent/'.stage/biggan'
    image=(modal.Image.debian_slim(python_version='3.11')
        .pip_install('torch==2.8.0',index_url='https://download.pytorch.org/whl/cpu')
        .pip_install('numpy==2.0.2','scipy==1.15.3','Pillow==11.3.0'))
    for filename in ('__init__.py','runtime.py','model.py','config.py','artifact-lock.json','LICENSE.upstream'):
        image=image.add_local_file(str(root/filename),'/opt/biggan/'+filename,copy=True)
    image=(image.add_local_file(str(stage/'pytorch_model_512.bin'),'/models/biggan/pytorch_model.bin',copy=True)
        .add_local_file(str(stage/'config_512.json'),'/models/biggan/config.json',copy=True)
        .env({'PYTHONPATH':'/opt','OMP_NUM_THREADS':'2','MKL_NUM_THREADS':'2'}))
else:
    image=None


def run_to_volume(seed,class_id,truncation,deadline_at,run_id,attempt_id,volume,secondary_class_id=None,class_mix=None,tertiary_class_id=None,tertiary_class_mix=None):
    from biggan.runtime import synthesize
    started=time.monotonic()
    if any(type(v) is not str or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',v) for v in (run_id,attempt_id)):
        raise ValueError('Invalid run identity')
    if type(deadline_at) not in (int,float) or not math.isfinite(deadline_at) or not time.time()<deadline_at<=time.time()+180:
        raise ValueError('Invalid deadline')
    png,receipt=synthesize(seed,class_id,truncation,deadline_at-2,secondary_class_id=secondary_class_id,class_mix=class_mix,tertiary_class_id=tertiary_class_id,tertiary_class_mix=tertiary_class_mix)
    receipt.update({'run_id':run_id,'attempt_id':attempt_id,'modal_image_id':os.environ.get('MODAL_IMAGE_ID'),
                    'total_function_seconds':time.monotonic()-started})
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
