"""Bind museum inference to the production queue and private result protocol."""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import time

HERE=Path(__file__).resolve().parent
SOURCE_FILES=('controls.py','runtime.py','production_runtime.py')

def runtime_digest():
    return hashlib.sha256(b''.join((HERE/name).read_bytes() for name in SOURCE_FILES)).hexdigest()

def profiles():
    return json.loads(Path('/opt/museum-profiles.json').read_text())

def validate_payload(body, registered):
    if not isinstance(body,dict) or body.get('model_id') not in registered:
        raise ValueError('Unsupported model')
    p=registered[body['model_id']]
    for key in ('run_id','attempt_id'):
        if type(body.get(key)) is not str or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',body[key]):
            raise ValueError('Invalid identity')
    from .controls import validate
    validate({'model':body['model_id'],'prompt':body.get('prompt'),'seed':body.get('seed')})
    if body.get('input')!={'kind':'text','prompt':body['prompt']} or body.get('parameters')!=p['parameters']:
        raise ValueError('Invalid parameters')
    if any(type(body['parameters'][k]) is not type(v) for k,v in p['parameters'].items()):
        raise ValueError('Invalid parameter type')
    if any(body.get(k)!=p[k] for k in ('accession_id','runtime_id','preset_id')):
        raise ValueError('Invalid accession')
    deadline=body.get('deadline_at')
    if type(deadline) not in (int,float) or not math.isfinite(deadline) or not time.time()<deadline<=time.time()+180:
        raise ValueError('Expired request')
    return p

def run_to_volume(body,volume):
    started=time.monotonic()
    p=validate_payload(body,profiles())
    from .runtime import generate
    result=generate({'model':body['model_id'],'prompt':body['prompt'],'seed':body['seed']})
    png=base64.b64decode(result['png'],validate=True)
    import torch,numpy,PIL
    receipt={'model_id':body['model_id'],'run_id':body['run_id'],'attempt_id':body['attempt_id'],
        'preset_id':p['preset_id'],'seed':body['seed'],'prompt':body['prompt'],'parameters':p['parameters'],
        'checkpoint_repo':p['checkpoint_repo'],'checkpoint_revision':p['checkpoint_revision'],
        'fidelity':'reconstruction','fidelity_note':p['fidelity_note'],'runtime_sha256':runtime_digest(),
        'device':'CPU','precision':'float32','versions':{'torch':str(torch.__version__),'numpy':str(numpy.__version__),'pillow':str(PIL.__version__),'checkpoint_provenance':p['fidelity_note']},
        'modal_image_id':os.environ.get('MODAL_IMAGE_ID'),'measurement_kind':'measured',
        'policy_version':'museum-native-v1','policy_allowed':True,
        'output_sha256':hashlib.sha256(png).hexdigest(),'output_bytes':len(png),
        'total_function_seconds':time.monotonic()-started,'unknown_words':result['unknown_words']}
    if receipt['runtime_sha256']!=p['runtime_sha256']:raise ValueError('Wrong runtime')
    if time.time()>=body['deadline_at']:raise TimeoutError('Deadline before publication')
    destination=Path('/results')/body['attempt_id'];destination.mkdir(exist_ok=False)
    try:
        (destination/'image.png').write_bytes(png)
        (destination/'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
    except BaseException:
        shutil.rmtree(destination,ignore_errors=True)
        raise
    return {'attempt_id':body['attempt_id']}
