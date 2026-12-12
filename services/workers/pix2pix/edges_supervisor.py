"""Credential-free CPU child, 60s wall bound within the absolute queue deadline."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from .edges_runner import validate_request


def run_private(request,stage_dir,source_bytes):
    validate_request(request)
    if not isinstance(source_bytes,bytes) or len(source_bytes)>1024*1024 or hashlib.sha256(source_bytes).hexdigest()!=request['source_image_sha256']:raise ValueError('Private source integrity mismatch')
    with tempfile.TemporaryDirectory(prefix='pix2pix-edges-') as work:
        directory=Path(work);request_path=directory/'request.json';source=directory/'source.png';output=directory/'out'
        request_path.write_text(json.dumps(request));source.write_bytes(source_bytes)
        env={key:os.environ[key] for key in ['PATH','LD_LIBRARY_PATH','LANG'] if key in os.environ}
        env.update({'HOME':work,'TMPDIR':work,'PYTHONDONTWRITEBYTECODE':'1','CUDA_VISIBLE_DEVICES':'',
                    'OMP_NUM_THREADS':'2','HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'})
        remaining=min(60,request['deadline_at']-time.time()-2)
        if remaining<=0:raise TimeoutError('Deadline before edge worker')
        command=[sys.executable,str(Path(__file__).with_name('edges_runner.py')),str(request_path),str(stage_dir),str(source),str(output)]
        subprocess.run(command,cwd=work,env=env,check=True,timeout=remaining)
        if time.time()>=request['deadline_at']:raise TimeoutError('Deadline before result')
        if (output/'image.png').stat().st_size>1024*1024 or (output/'receipt.json').stat().st_size>65536:raise ValueError('Output size cap')
        return (output/'image.png').read_bytes(),json.loads((output/'receipt.json').read_text())
