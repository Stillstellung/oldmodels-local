"""Two recovered digit decoders, offline CPU only; no training dependencies."""
import hashlib
import importlib.util
import json
import math
import os
import re
import shutil
import time
from pathlib import Path
import modal
if modal.is_local():
    workers=Path(__file__).resolve().parent.parent
    image=modal.Image.debian_slim(python_version='3.11').pip_install('numpy==2.0.2','Pillow==11.3.0')
    for name in ('draw','vae'):
        for file in ('runtime.py','artifact-lock.json'):
            image=image.add_local_file(str(workers/name/file),f'/opt/early/{name}/{file}',copy=True)
    image=(image.add_local_file(str(workers/'.stage/pre-deepdream/draw-ericjang/decoder.npz'),'/opt/early/draw/weights.npz',copy=True)
        .add_local_file(str(workers/'.stage/pre-deepdream/vae-kingma2014/models/mnist_z_x_50-500-500_longrun/w_best.ndict.tar.gz'),'/opt/early/vae/weights.tar.gz',copy=True))
else:
    image=None

def run_to_volume(model_id,seed,deadline_at,run_id,attempt_id,volume):
    started=time.monotonic()
    if model_id not in ('draw','original-vae'): raise ValueError('Invalid model')
    if any(type(v) is not str or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',v) for v in (run_id,attempt_id)): raise ValueError('Invalid identity')
    if type(seed) is not int or not 0<=seed<=4294967295: raise ValueError('Invalid seed')
    if type(deadline_at) not in (int,float) or not math.isfinite(deadline_at) or not time.time()<deadline_at<=time.time()+120: raise ValueError('Invalid deadline')
    name='draw' if model_id=='draw' else 'vae'
    root=Path('/opt/early')/name
    spec=importlib.util.spec_from_file_location('early_'+name,root/'runtime.py')
    runtime=importlib.util.module_from_spec(spec);spec.loader.exec_module(runtime)
    # The container image links the weights to the read-only model volume, and
    # the VAE runtime refuses a symlink. Resolve the link here; the runtime
    # still checks the size and hash of the file it reads.
    weights=(root/('weights.npz' if name=='draw' else 'weights.tar.gz')).resolve()
    png,receipt=runtime.synthesize(seed,deadline_at-2,weights)
    receipt.update({'model_id':model_id,'run_id':run_id,'attempt_id':attempt_id,'preset_id':model_id+'-mnist-28-v1',
        'parameters':{'model_id':model_id,'width':28,'height':28,'image_count':1},'fidelity':'reconstruction',
        'measurement_kind':'measured','policy_version':'digit-generation-v1','policy_allowed':True,
        'policy_note':'Fixed handwritten-digit generator; no content classifier applied.',
        'device':'CPU','runtime_sha256':hashlib.sha256((root/'runtime.py').read_bytes()).hexdigest(),
        'modal_image_id':os.environ.get('MODAL_IMAGE_ID'),'total_function_seconds':time.monotonic()-started})
    if time.time()>=deadline_at: raise TimeoutError('Deadline before publication')
    destination=Path('/results')/attempt_id;destination.mkdir(exist_ok=False)
    try:
        (destination/'image.png').write_bytes(png)
        (destination/'receipt.json').write_text(json.dumps(receipt))
        volume.commit()
    except BaseException:
        shutil.rmtree(destination,ignore_errors=True)
        raise
    return {'attempt_id':attempt_id}
