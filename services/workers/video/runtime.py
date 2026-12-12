"""Offline Diffusers compatibility runtime with native-frame provenance."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time


def generate(parameters, deadline, *, root=Path('/opt/video'), device='cuda'):
    if device not in ('cuda', 'mps'):
        raise ValueError('Unsupported Text2Video-Zero device')
    started = time.monotonic()
    import numpy as np
    import torch
    from PIL import Image
    from diffusers import TextToVideoZeroPipeline, DDIMScheduler
    from services.workers.video.controls import validate
    parameters = validate(parameters)
    if parameters['model'] != 'text2video-zero':
        raise ValueError('Wrong worker')
    torch.set_num_threads(2)
    lock_bytes = (root/'artifact-lock.json').read_bytes()
    lock = json.loads(lock_bytes)
    # Keep the original checkpoint and checker. Metal uses float32 model
    # operations and diffusers transfers the seeded CPU noise to the device.
    dtype = torch.float32 if device == 'mps' else torch.float16
    generator_device = 'cpu' if device == 'mps' else device
    pipe = TextToVideoZeroPipeline.from_pretrained(root/'base', torch_dtype=dtype,
        variant='fp16', use_safetensors=True, local_files_only=True).to(device)
    if pipe.safety_checker is None or pipe.feature_extractor is None:
        raise ValueError('Missing video checker')
    pipe.scheduler = DDIMScheduler.from_config(pipe.scheduler.config)
    pipe.enable_vae_slicing()
    pipe.set_progress_bar_config(disable=True)
    if len(pipe.tokenizer(parameters['text'], truncation=False).input_ids) > 77:
        raise ValueError('Prompt exceeds the model token window')
    loaded = time.monotonic()
    def check_deadline(*args):
        if time.time() >= deadline-10:
            raise TimeoutError('Video deadline reached')
    check_deadline()
    with torch.inference_mode():
        output = pipe(prompt=parameters['text'], video_length=8, height=512, width=512,
            num_inference_steps=50, t0=44, t1=47, guidance_scale=parameters['guidance'],
            motion_field_strength_x=parameters['motion_x'], motion_field_strength_y=parameters['motion_y'],
            generator=torch.Generator(device=generator_device).manual_seed(parameters['seed']),
            callback=check_deadline, callback_steps=1)
    inferred = time.monotonic()
    if (output.nsfw_content_detected is None or len(output.nsfw_content_detected) != 8
            or any(output.nsfw_content_detected)):
        raise ValueError('Video output was blocked by the model checker')
    frames = output.images
    if frames.shape != (8, 512, 512, 3) or not np.isfinite(frames).all():
        raise ValueError('Invalid generated frames')
    frames = (np.clip(frames, 0, 1)*255).round().astype('uint8')
    frame_hashes = [hashlib.sha256(frame.tobytes()).hexdigest() for frame in frames]
    if len(set(frame_hashes)) < 2:
        raise ValueError('Generated video has no distinct frames')
    with tempfile.TemporaryDirectory() as work:
        path = Path(work)/'video.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','rawvideo','-pixel_format','rgb24','-video_size','512x512',
            '-framerate','4','-i','pipe:0','-an','-c:v','libx264','-crf','18','-preset','fast',
            '-pix_fmt','yuv420p','-movflags','+faststart','-map_metadata','-1',str(path)],
            input=frames.tobytes(), capture_output=True, check=True, timeout=max(1,min(20,deadline-time.time())))
        mp4 = path.read_bytes()
        poster = io.BytesIO(); Image.fromarray(frames[0]).save(poster, format='PNG')
        png = poster.getvalue()
        probe = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(path)],timeout=5))['streams']
    if len(mp4)>1800000 or len(png)>800000 or len(probe)!=1:
        raise ValueError('Video output exceeded its bound')
    stream=probe[0]
    if stream['codec_name']!='h264' or stream['pix_fmt']!='yuv420p' or stream['width']!=512 or stream['height']!=512 or int(stream['nb_frames'])!=8:
        raise ValueError('Invalid encoded video')
    receipt = {'version':1,'model':'text2video-zero','parameters':parameters,'width':512,'height':512,'frames':8,'fps':4,
        'duration_seconds':2,'codec':'h264','pixel_format':'yuv420p','silent':True,'bytes':len(mp4),
        'sha256':hashlib.sha256(mp4).hexdigest(),'poster_sha256':hashlib.sha256(png).hexdigest(),
        'frame_rgb_sha256':frame_hashes,'encoding':'MP4 derivative from eight native RGB frames; no interpolation or upscaling',
        'inference_dtype':'float32' if device=='mps' else 'float16', 'generator_device':generator_device,
        'steps':50,'t0':44,'t1':47,'scheduler':'DDIM','base_revision':lock['base']['revision'],
        'base_model':lock['base']['repo'],'implementation':'diffusers==0.33.1','torch':str(torch.__version__),
        'artifact_lock_sha256':hashlib.sha256(lock_bytes).hexdigest(),
        'runtime_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'modal_image_id':os.environ.get('MODAL_IMAGE_ID'), 'load_seconds':loaded-started,
        'inference_seconds':inferred-loaded,'function_seconds':time.monotonic()-started,
        'fidelity':lock['fidelity']}
    return {'mp4':base64.b64encode(mp4).decode(),'poster':base64.b64encode(png).decode(),'receipt':json.loads(json.dumps(receipt,allow_nan=False))}
