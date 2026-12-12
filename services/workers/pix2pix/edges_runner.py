"""Offline bounded edge-mode CLI. No author export executes code."""
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import sys
import time
if __package__:
    from .edges import LOCK, PRESET_IDS, DEVIATIONS, load_pict, infer
else:
    from edges import LOCK, PRESET_IDS, DEVIATIONS, load_pict, infer


def validate_request(request):
    required={'preset_id','run_id','attempt_id','source_image_id','source_image_sha256','seed','deadline_at'}
    if not isinstance(request,dict) or set(request)!=required:raise ValueError('Invalid request fields')
    if not isinstance(request['preset_id'],str) or request['preset_id'] not in PRESET_IDS:raise ValueError('Unknown edge preset')
    for key in ['run_id','attempt_id']:
        if not isinstance(request[key],str) or not re.fullmatch('[a-z0-9][a-z0-9._-]{0,95}',request[key]):raise ValueError('Invalid identity')
    if not isinstance(request['source_image_id'],str) or not re.fullmatch('upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',request['source_image_id']):raise ValueError('Invalid source ID')
    if not isinstance(request['source_image_sha256'],str) or not re.fullmatch('[a-f0-9]{64}',request['source_image_sha256']):raise ValueError('Invalid source hash')
    if type(request['seed']) is not int or not 0<=request['seed']<=4294967295:raise ValueError('Invalid seed')
    if type(request['deadline_at']) not in (float,int) or not math.isfinite(request['deadline_at']) or request['deadline_at']<=time.time():raise ValueError('Invalid deadline')
    return request


def decode_source(data,sha):
    import numpy as np
    from PIL import Image
    if not isinstance(data,bytes) or len(data)>1024*1024 or hashlib.sha256(data).hexdigest()!=sha:raise ValueError('Source integrity mismatch')
    with Image.open(io.BytesIO(data)) as image:
        if image.format!='PNG' or image.mode!='RGB' or image.size!=(512,512) or getattr(image,'n_frames',1)!=1:raise ValueError('Expected single 512 RGB PNG')
        rgb=np.asarray(image)
        if not (np.array_equal(rgb[:,:,0],rgb[:,:,1]) and np.array_equal(rgb[:,:,1],rgb[:,:,2])):raise ValueError('Expected grayscale edge drawing')
        return np.asarray(image.resize((256,256),Image.Resampling.NEAREST)).copy()


def main():
    started=time.monotonic()
    request=validate_request(json.loads(Path(sys.argv[1]).read_text()))
    stage=Path(sys.argv[2]);source=Path(sys.argv[3]);output=Path(sys.argv[4])
    if source.is_symlink() or source.stat().st_size>1024*1024:raise ValueError('Invalid source file')
    source_bytes=source.read_bytes();rgb=decode_source(source_bytes,request['source_image_sha256'])
    spec=LOCK['models'][request['preset_id']]
    weights=load_pict(stage/spec['filename'],request['preset_id'])
    import torch,numpy,PIL
    from PIL import Image
    torch.set_num_threads(2);torch.set_num_interop_threads(1)
    if torch.cuda.is_available():raise ValueError('CPU-only runtime required')
    load_seconds=time.monotonic()-started;forward=time.monotonic()
    result=infer(rgb,weights);inference_seconds=time.monotonic()-forward
    if time.time()>=request['deadline_at']:raise TimeoutError('Deadline before output')
    output.mkdir(exist_ok=False);Image.fromarray(result,'RGB').save(output/'image.png',format='PNG')
    png=(output/'image.png').read_bytes()
    receipt={'model_id':'pix2pix','preset_id':request['preset_id'],'status':'succeeded','measurement_kind':'measured',
      'fidelity':'reconstruction','run_id':request['run_id'],'attempt_id':request['attempt_id'],'seed':request['seed'],
      'source_image_id':request['source_image_id'],'source_image_sha256':request['source_image_sha256'],
      'source_width':512,'source_height':512,'source_mode':'RGB grayscale edges','source_bytes':len(source_bytes),
      'parameters':{'model_id':'pix2pix','width':256,'height':256,'image_count':1,'direction':'AtoB'},
      'code_revision':LOCK['code_revision'],'model_revision':LOCK['model_revision'],
      'checkpoint_sha256':spec['sha256'],'checkpoint_bytes':spec['bytes'],'checkpoint_filename':spec['filename'],
      'adapter_code_sha256':hashlib.sha256(Path(__file__).with_name('edges.py').read_bytes()).hexdigest(),
      'normalization':'per-image spatial batch statistics; epsilon 1e-5','dropout':False,
      'weight_format':'publisher browser-export 256-entry mu-law float32 codebook + uint8 indices',
      'precision':'float32','device':'cpu','gpu':None,'seed_used':False,'deviations':DEVIATIONS,
      'versions':{'torch':str(torch.__version__),'numpy':str(numpy.__version__),'pillow':str(PIL.__version__)},
      'load_seconds':load_seconds,'inference_seconds':inference_seconds,'total_function_seconds':time.monotonic()-started,
      'output_sha256':hashlib.sha256(png).hexdigest(),'output_bytes':len(png),'output_width':256,'output_height':256}
    (output/'receipt.json').write_text(json.dumps(receipt))

if __name__=='__main__':main()
