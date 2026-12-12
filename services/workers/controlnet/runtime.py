"""Pinned ControlNet v1 Canny + SD1.5 reconstruction; private, offline inference."""
import hashlib
import io
import json
import math
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PARAMETERS = {'model_id':'controlnet','width':512,'height':512,'image_count':1,'steps':20,'guidance_scale':7.5,'sampler':'ddim','control_strength':1,'canny_low_threshold':100,'canny_high_threshold':200}
ROOT = Path('/opt/controlnet')


def validate_parameters(value):
    if not isinstance(value,dict) or set(value) not in (set(PARAMETERS),set(PARAMETERS)|{'control_mode'}):
        raise ValueError('Invalid ControlNet parameters')
    for key,expected in PARAMETERS.items():
        actual=value[key]
        if key=='control_strength':
            if type(actual) not in (int,float) or not math.isfinite(actual) or not 0<=actual<=2:
                raise ValueError('ControlNet strength must be from 0 to 2')
        elif type(actual) is not type(expected) or actual!=expected:
            raise ValueError('Invalid fixed ControlNet parameter')
    if 'control_mode' in value and value['control_mode'] not in ('canny','qr-monster'):
        raise ValueError('Invalid ControlNet mode')
    return dict(value)


def infer(request_path, work):
    import cv2
    import numpy as np
    import torch
    from PIL import Image
    from diffusers import ControlNetModel, StableDiffusionControlNetPipeline, DDIMScheduler
    request=json.loads(Path(request_path).read_text())
    parameters=validate_parameters(request.get('parameters',dict(PARAMETERS)))
    source=Path(work,'source.png').read_bytes()
    if hashlib.sha256(source).hexdigest()!=request['source_sha256']: raise ValueError('Source integrity failure')
    picture=Image.open(io.BytesIO(source))
    if picture.size!=(512,512) or picture.format!='PNG': raise ValueError('Invalid source dimensions')
    qr_monster=parameters.get('control_mode','canny')=='qr-monster'
    if qr_monster:
        control=picture.convert('RGB')
    else:
        edges=cv2.Canny(np.array(picture.convert('RGB')),100,200)
        control=Image.fromarray(np.repeat(edges[:,:,None],3,axis=2))
    network=ControlNetModel.from_pretrained(ROOT/('qr-monster' if qr_monster else 'controlnet'),torch_dtype=torch.float16,use_safetensors=True,local_files_only=True)
    pipe=StableDiffusionControlNetPipeline.from_pretrained(ROOT/'base',controlnet=network,safety_checker=None,requires_safety_checker=False,torch_dtype=torch.float16,variant='fp16',use_safetensors=True,local_files_only=True)
    pipe.scheduler=DDIMScheduler.from_config(pipe.scheduler.config)
    pipe.to('cuda');pipe.enable_attention_slicing()
    if len(pipe.tokenizer(request['prompt'],truncation=False)['input_ids'])>77: raise ValueError('Prompt too long')
    result=pipe(request['prompt'],image=control,num_inference_steps=20,guidance_scale=7.5,controlnet_conditioning_scale=float(parameters['control_strength']),eta=0.0,generator=torch.Generator(device='cuda').manual_seed(request['seed']))
    result.images[0].save(Path(work,'image.png'))
    lock_path=ROOT/('artifact-lock-qrmonster.json' if qr_monster else 'artifact-lock.json')
    lock=json.loads(lock_path.read_text())
    pins={c['name']:c['revision'] for c in lock['components']}
    output_bytes=Path(work,'image.png').read_bytes()
    receipt={**request,'model_id':'controlnet','measurement_kind':'measured','controlnet_checkpoint_sha256':lock['components'][0]['files'][1]['sha256'],'output_sha256':hashlib.sha256(output_bytes).hexdigest(),'output_bytes':len(output_bytes),'width':512,'height':512,'parameters':parameters,'controlnet_revision':pins['controlnet'],'base_revision':pins['base'],'artifact_lock_sha256':hashlib.sha256(lock_path.read_bytes()).hexdigest(),'policy_version':'controlnet-canny-v1','policy_allowed':True,'safety_check':'not performed; prompt admission only','fidelity':'reconstruction','precision':'fp16','sampler':'DDIM','canny_sha256':hashlib.sha256(control.tobytes()).hexdigest()}
    Path(work,'receipt.json').write_text(json.dumps(receipt))


def run_to_volume(prompt,source_png,source_sha,seed,deadline_at,run_id,attempt_id,volume,parameters=None):
    import re
    parameters=validate_parameters(dict(PARAMETERS) if parameters is None else parameters)
    if any(not isinstance(v,str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',v) for v in [run_id,attempt_id]): raise ValueError('Invalid identity')
    if not isinstance(prompt,str) or not prompt.strip() or len(prompt)>500 or type(seed) is not int or not 0<=seed<=4294967295: raise ValueError('Invalid input')
    if not isinstance(source_png,bytes) or not 0<len(source_png)<=1024*1024 or hashlib.sha256(source_png).hexdigest()!=source_sha: raise ValueError('Invalid source')
    with tempfile.TemporaryDirectory(prefix='controlnet-') as work:
        Path(work,'source.png').write_bytes(source_png)
        Path(work,'request.json').write_text(json.dumps({'prompt':prompt,'seed':seed,'source_sha256':source_sha,'parameters':parameters}))
        remaining=min(360,deadline_at-time.time()-2)
        if remaining<=0: raise TimeoutError('Deadline passed')
        subprocess.run([sys.executable,str(ROOT/'runtime.py'),str(Path(work,'request.json')),work],check=True,timeout=remaining)
        if time.time()>=deadline_at: raise TimeoutError('Deadline passed')
        if Path(work,'rejection.json').exists():
            return {'attempt_id':attempt_id,'error_code':'policy_blocked'}
        receipt=json.loads(Path(work,'receipt.json').read_text())
        receipt.update({'run_id':run_id,'attempt_id':attempt_id,'modal_image_id':os.environ.get('MODAL_IMAGE_ID'),'container_digest':None})
        destination=Path('/results',attempt_id);destination.mkdir(exist_ok=True)
        (destination/'image.png').write_bytes(Path(work,'image.png').read_bytes())
        (destination/'receipt.json').write_text(json.dumps(receipt));volume.commit()
    return {'attempt_id':attempt_id}

if __name__=='__main__': infer(sys.argv[1],sys.argv[2])
