"""Original CogVideo adapter. Work happens in a deadline-bound subprocess."""
import base64
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time


def generate(request, deadline, *, archive=Path('/archive')):
    from services.workers.video.cogvideo.controls import validate
    request = validate(request, deadline)
    started = time.monotonic()
    root = Path('/opt/cogvideo')
    lock_bytes = (root/'artifact-lock.json').read_bytes()
    lock = json.loads(lock_bytes)
    accession_bytes = (archive/'accession.json').read_bytes()
    accession = json.loads(accession_bytes)
    if hashlib.sha256(accession_bytes).hexdigest() != lock.get('accession_sha256'):
        raise RuntimeError('CogVideo accession manifest checksum mismatch')
    if not accession.get('completed_at_utc'):
        raise RuntimeError('CogVideo preservation is incomplete')
    expected_files = lock.get('preserved_files')
    if not expected_files or {i['path']: (i['size'], i['sha256']) for i in expected_files} != {i['path']: (i['size'], i['sha256']) for i in accession['files']}:
        raise RuntimeError('CogVideo accession has not been pinned for serving')
    for item in expected_files:
        if (archive/item['path']).stat().st_size != item['size']:
            raise RuntimeError('CogVideo preserved component is incomplete')
    with tempfile.TemporaryDirectory(prefix='cogvideo-') as work:
        work = Path(work)
        prompt_file = work/'prompt.txt'
        prompt_file.write_text(request['text']+'\n')
        output = work/'frames'
        child = Path(__file__).with_name('child.py')
        command = ['/opt/cogvideo-venv/bin/python', str(child), '--input-source', str(prompt_file), '--output-path', str(output),
            '--parallel-size','1','--both-stages','--use-guidance-stage1','--guidance-alpha','3.0',
            '--generate-frame-num','5','--tokenizer-type','fake','--mode','inference','--distributed-backend','nccl',
            '--fp16','--model-parallel-size','1','--temperature','1.05','--coglm-temperature2','0.89',
            '--top_k','12','--sandwich-ln','--seed',str(request['seed']),'--num-workers','0','--batch-size','1',
            '--max-inference-batch-size','8','--stage1-max-inference-batch-size','1']
        env = dict(os.environ, SAT_HOME=str(archive), COGVIDEO_RECEIPT_PATH=str(work/'environment.json'), MASTER_ADDR='127.0.0.1', MASTER_PORT='29517', WORLD_SIZE='1', RANK='0', LOCAL_RANK='0')
        env.pop('PYTHONPATH', None)
        env.pop('PYTHONHOME', None)
        env['PYTHONNOUSERSITE'] = '1'
        env['PYTHONUNBUFFERED'] = '1'
        with (work/'runtime.log').open('wb') as log:
            process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, env=env, start_new_session=True)
            try:
                result = process.wait(timeout=max(1, deadline-time.time()-15))
            except BaseException as error:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait(timeout=5)
                if isinstance(error, subprocess.TimeoutExpired):
                    raise TimeoutError('Original CogVideo exceeded its deadline') from error
                raise
        if result:
            raise RuntimeError('Original CogVideo worker failed')
        inferred = time.monotonic()
        from PIL import Image
        import numpy as np
        paths = sorted(output.glob('0_cogvideo/frames/0/[0-9][0-9][0-9][0-9].png'))
        if len(paths) != 33:
            raise ValueError('Original CogVideo did not produce 33 frames')
        frames = np.stack([np.asarray(Image.open(path).convert('RGB')) for path in paths])
        if frames.shape != (33,480,480,3) or frames.dtype != np.uint8:
            raise ValueError('Unexpected CogVideo frame dimensions')
        mp4_path = work/'video.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','rawvideo','-pixel_format','rgb24','-video_size','480x480',
            '-framerate','8','-i','pipe:0','-an','-c:v','libx264','-crf','18','-preset','fast',
            '-pix_fmt','yuv420p','-movflags','+faststart','-map_metadata','-1',str(mp4_path)],
            input=frames.tobytes(), capture_output=True, check=True, timeout=max(1,min(12,deadline-time.time())))
        mp4 = mp4_path.read_bytes()
        png = paths[0].read_bytes()
        stream = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(mp4_path)],timeout=3))['streams']
        if len(stream)!=1 or stream[0]['codec_name']!='h264' or stream[0]['pix_fmt']!='yuv420p' or int(stream[0]['nb_frames'])!=33 or len(mp4)>2_500_000 or len(png)>750_000:
            raise ValueError('CogVideo MP4 verification failed')
        compatibility = json.loads((root/'compatibility.json').read_text())
        receipt = {'version':1,'model':'cogvideo','parameters':request,'width':480,'height':480,'frames':33,'fps':8,
            'duration_seconds':33/8,'codec':'h264','pixel_format':'yuv420p','silent':True,'bytes':len(mp4),
            'sha256':hashlib.sha256(mp4).hexdigest(),'poster_sha256':hashlib.sha256(png).hexdigest(),
            'frame_rgb_sha256':[hashlib.sha256(frame.tobytes()).hexdigest() for frame in frames],
            'encoding':'MP4 derivative from 33 PNG frames after original learned CogView2 DSR and original per-frame normalization; no extra interpolation or upscaling',
            'implementation':'Original CogVideo 2022; SwissArmyTransformer 0.2.9; icetk 0.0.4',
            'source_revision':lock['source']['revision'],'artifact_lock_sha256':hashlib.sha256(lock_bytes).hexdigest(),
            'accession_sha256':hashlib.sha256(accession_bytes).hexdigest(),
            'runtime_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'compatibility':compatibility,
            'modal_image_id':os.environ.get('MODAL_IMAGE_ID'),'pipeline_seconds':inferred-started,
            'function_seconds':time.monotonic()-started, 'environment':json.loads((work/'environment.json').read_text()),
            'child_sha256':hashlib.sha256(child.read_bytes()).hexdigest(), 'fidelity':lock['fidelity']}
        return {'mp4':base64.b64encode(mp4).decode(),'poster':base64.b64encode(png).decode(),'receipt':json.loads(json.dumps(receipt,allow_nan=False))}
