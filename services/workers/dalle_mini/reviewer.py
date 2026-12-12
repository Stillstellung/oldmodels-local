"""Separate bounded Python3.10 CPU checker; called after the JAX child exits."""
import json
import os
from pathlib import Path
import signal
import subprocess
import time

REVIEW_VOLUME_NAME='oldmodels-laion400m-artifacts'
REVIEW_MOUNT_PATH='/opt/mini-review-models'
REVIEW_PYTHON='/opt/mini-review/bin/python'
WORKER='/opt/mini-worker'
POLICY_VERSION='mini-beta-v1'


def review_file(image, context):
    deadline=context['deadline_at']; remaining=min(120,deadline-time.time()-2)
    if remaining<=0: raise TimeoutError('Mini review deadline passed')
    work=Path(image).parent; target=work/'review.json'
    env={key:os.environ[key] for key in ('PATH','LANG') if key in os.environ}
    env.update({'HOME':str(work),'TMPDIR':str(work),'PYTHONNOUSERSITE':'1','PYTHONDONTWRITEBYTECODE':'1',
                'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1','TOKENIZERS_PARALLELISM':'false',
                'OMP_NUM_THREADS':'1','CUDA_VISIBLE_DEVICES':'','NVIDIA_VISIBLE_DEVICES':'none'})
    process=subprocess.Popen([REVIEW_PYTHON,WORKER+'/safety.py','--image',str(image),
                              '--root',REVIEW_MOUNT_PATH+'/safety','--lock',WORKER+'/safety-lock.json',
                              '--output',str(target),'--deadline-at',str(deadline)],
                              cwd=work,env=env,user=65534,group=65534,start_new_session=True,
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try: stdout,stderr=process.communicate(timeout=remaining)
    except BaseException:
        try: os.killpg(process.pid,signal.SIGKILL)
        except ProcessLookupError: pass
        process.wait(); raise
    if process.returncode: raise RuntimeError('Mini external output review failed: '+(stderr+stdout)[-1500:])
    if time.time()>=deadline: raise TimeoutError('Mini review deadline passed')
    result=json.loads(target.read_text())
    if not isinstance(result,dict) or type(result.get('policy_allowed')) is not bool or result.get('policy_version')!=POLICY_VERSION:
        raise RuntimeError('Mini invalid external review decision')
    if result.get('output_sha256')!=context['output_sha256'] or type(result.get('output_bytes')) is not int or result.get('output_bytes')!=context['output_bytes']:
        raise RuntimeError('Mini reviewed output binding mismatch')
    return result
