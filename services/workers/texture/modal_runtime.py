"""Bounded, secretless CPU texture synthesis with private result publication."""
import hashlib
import io
import json
import math
import os
import re
import shutil
import time
from pathlib import Path
import modal

if modal.is_local():
    here=Path(__file__).parent
    image=(modal.Image.debian_slim(python_version='3.11').pip_install('numpy==2.0.2','Pillow==11.3.0')
        .add_local_file(str(here/'runtime.py'),'/opt/texture/runtime.py',copy=True))
else:
    image=None

def run_to_volume(model_id, source_png, source_sha, seed, deadline_at, run_id, attempt_id, volume):
    import sys
    sys.path.insert(0,'/opt/texture')
    from runtime import synthesize
    import numpy as np
    from PIL import Image, __version__ as pillow_version
    started=time.monotonic()
    if model_id not in ('efros-leung','image-quilting'): raise ValueError('Unknown texture')
    if any(type(v) is not str or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',v) for v in (run_id,attempt_id)): raise ValueError('Invalid identity')
    if type(deadline_at) not in (int,float) or not math.isfinite(deadline_at) or not time.time()<deadline_at<=time.time()+150: raise ValueError('Invalid deadline')
    if not isinstance(source_png,bytes) or not 0<len(source_png)<=1048576 or hashlib.sha256(source_png).hexdigest()!=source_sha: raise ValueError('Invalid source')
    with Image.open(io.BytesIO(source_png)) as source:
        if source.format!='PNG' or source.size!=(512,512) or source.mode!='RGB': raise ValueError('Invalid source format')
        source.verify()
    loaded=time.monotonic()
    png,receipt=synthesize(source_png,'efros-leung' if model_id=='efros-leung' else 'quilting',seed,deadline_at-2)
    algorithm_parameters=receipt['parameters']
    receipt.update({'model_id':model_id,'preset_id':model_id+'-128-v1','run_id':run_id,'attempt_id':attempt_id,
        'parameters':{'model_id':model_id,'width':128,'height':128,'image_count':1},'algorithm_parameters':algorithm_parameters,
        'policy_allowed':True,'policy_version':'private-texture-upload-v1','policy_note':'Private source transformation; no content classifier applied.',
        'runtime_sha256':hashlib.sha256(Path('/opt/texture/runtime.py').read_bytes()).hexdigest(),
        'device':'CPU','precision':'float32','measurement_kind':'measured','modal_image_id':os.environ.get('MODAL_IMAGE_ID'),
        'versions':{'numpy':np.__version__,'pillow':pillow_version,'python':sys.version},
        'load_seconds':loaded-started,'inference_seconds':time.monotonic()-loaded,'total_function_seconds':time.monotonic()-started})
    if time.time()>=deadline_at: raise TimeoutError('Deadline before publication')
    destination=Path('/results')/attempt_id
    destination.mkdir(exist_ok=False)
    try:
        (destination/'image.png').write_bytes(png)
        (destination/'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
    except BaseException:
        shutil.rmtree(destination,ignore_errors=True)
        raise
    return {'attempt_id':attempt_id}
