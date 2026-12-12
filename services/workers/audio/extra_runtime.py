"""Original AudioLDM/AudioCraft checkpoints with local-only inference dependencies."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time

ROOT=Path('/opt/extra')
_models={}


def package(request, samples, sample_rate, started, **extra):
    import base64
    import numpy as np
    from scipy.io import wavfile
    samples=np.asarray(samples).reshape(-1)
    if not np.isfinite(samples).all() or np.max(np.abs(samples))<1e-5:
        raise ValueError('Audio output was empty or invalid')
    native_samples=len(samples)
    target_samples=round(request['duration']*sample_rate)
    if not target_samples<=native_samples<=target_samples+round(.3*sample_rate):
        raise ValueError('Unexpected generated length')
    samples=samples[:target_samples]
    if samples.dtype != np.int16:
        samples=(np.clip(samples,-1,1)*32767).astype(np.int16)
    if not 0<len(samples)<=sample_rate*10:
        raise ValueError('Unexpected audio duration')
    stream=io.BytesIO();wavfile.write(stream,sample_rate,samples);wav=stream.getvalue()
    lockpath=ROOT/'extra-artifact-lock.json';lock=json.loads(lockpath.read_text())
    receipt=dict(version=1,model=request['model'],parameters=request,sample_rate=sample_rate,channels=1,
        encoding='PCM16 WAV',duration_seconds=len(samples)/sample_rate,bytes=len(wav),sha256=hashlib.sha256(wav).hexdigest(),
        function_seconds=round(time.monotonic()-started,3),source_revision=lock[request['model']]['revision'],
        artifact_lock_sha256=hashlib.sha256(lockpath.read_bytes()).hexdigest(),modal_image_id=os.environ.get('MODAL_IMAGE_ID'),
        native_samples=native_samples,trimmed_samples=native_samples-target_samples,dependency_lock_sha256=hashlib.sha256((ROOT/'python-packages.txt').read_bytes()).hexdigest(),**extra)
    return {'wav':base64.b64encode(wav).decode(),'receipt':json.loads(json.dumps(receipt,allow_nan=False))}


def audioldm(request, *, device='cuda'):
    from services.workers.audio.controls import validate
    validate(request);started=time.monotonic()
    import torch
    torch.set_num_threads(2)
    sys.path.insert(0,str(ROOT/'audioldm/source'))
    from audioldm import LatentDiffusion, text_to_audio
    from audioldm.utils import default_audioldm_config
    key=('audioldm',device)
    if key not in _models:
        config=default_audioldm_config('audioldm-s-full')['model']['params']
        config.update(device=device,cond_stage_key='text')
        model=LatentDiffusion(**config)
        checkpoint=torch.load(ROOT/'audioldm/audioldm-s-full.ckpt',map_location='cpu')
        result=model.load_state_dict(checkpoint['state_dict'],strict=False)
        # The author documents this non-learned Transformers position buffer.
        allowed={'cond_stage_model.model.text_branch.embeddings.position_ids'}
        if result.missing_keys or set(result.unexpected_keys)-allowed:
            raise ValueError(f'Incomplete checkpoint coverage: {result}')
        del checkpoint
        model=model.eval().to(device);model.cond_stage_model.embed_mode='text'
        _models[key]=model
    samples=text_to_audio(_models[key],text=request['text'],seed=request['seed'],
        ddim_steps=request['steps'],duration=request['duration'],guidance_scale=request['guidance'],
        batchsize=1,n_candidate_gen_per_text=1)
    return package(request,samples,16000,started,checkpoint='audioldm-s-full',candidates=1,torch_version=str(torch.__version__))


def musicgen(request, *, device='cuda'):
    from services.workers.audio.controls import validate
    validate(request);started=time.monotonic()
    import numpy as np
    import torch
    import random
    torch.set_num_threads(2)
    sys.path.insert(0,str(ROOT/'musicgen/source'))
    from audiocraft.models import MusicGen
    if device != 'cuda':
        from audiocraft.modules.transformer import set_efficient_attention_backend
        set_efficient_attention_backend('torch')
    if 'musicgen' not in _models:
        _models['musicgen']=MusicGen.get_pretrained(str(ROOT/'musicgen'),device=device)
    model=_models['musicgen']
    random.seed(request['seed']);np.random.seed(request['seed']);torch.manual_seed(request['seed'])
    model.set_generation_params(duration=request['duration'],temperature=request['temperature'],
        cfg_coef=request['guidance'],top_k=250,top_p=0,use_sampling=True)
    with torch.inference_mode():
        samples=model.generate([request['text']],progress=False)[0,0].float().cpu().numpy()
    return package(request,samples,model.sample_rate,started,checkpoint='facebook/musicgen-small',
        decoder='Original EnCodec 32 kHz',top_k=250,torch_version=str(torch.__version__))
