"""Native child lifetime and credential boundary; no partial results escape."""
from pathlib import Path
import hashlib
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path("/opt/vqgan-worker") if Path("/opt/vqgan-worker").is_dir() else Path(__file__).resolve().parent


def child_environment(work, *, gpu=False):
    # No inherited credentials, cloud configuration, arbitrary module paths, or user files.
    return {'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(work),'TMPDIR':str(work),
            'PYTHONPATH':str(HERE),'G41_STAGE_DIR':'/opt/vqgan','G41_ALLOW_CUDA':'1' if gpu else '0',
            'CUDA_VISIBLE_DEVICES':'0' if gpu else '', 'OMP_NUM_THREADS':'2','MKL_NUM_THREADS':'2',
            'PYTHONDONTWRITEBYTECODE':'1','HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1',
            'TOKENIZERS_PARALLELISM':'false'}


def execute(args, work, deadline_at, *, gpu=False, review=False):
    remaining=min(300,deadline_at-time.time()-2)
    if remaining<=0: raise TimeoutError('Worker deadline expired')
    options={}
    if os.geteuid()==0:
        os.chown(work,65534,65534)
        for path in Path(work).rglob('*'): os.chown(path,65534,65534)
        options={'user':65534,'group':65534,'extra_groups':[]}
    proc=subprocess.Popen([sys.executable,*map(str,args)],cwd=work,env=child_environment(work,gpu=gpu),
                          stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                          start_new_session=True,**options)
    try:
        code=proc.wait(timeout=remaining)
    except BaseException:
        os.killpg(proc.pid,signal.SIGKILL);proc.wait()
        raise
    if code!=0:
        stage = 'Output review' if review else 'Historical generation'
        reason = 'policy rejection' if review and code == 65 else 'subprocess failure'
        raise RuntimeError(f'{stage}: {reason}; exit_status={code}')
    if time.time()>=deadline_at: raise TimeoutError('Worker deadline expired')


def probe():
    with tempfile.TemporaryDirectory(prefix='vqgan-probe-') as temp:
        work=Path(temp);out=work/'probe.json'
        try:
            execute([HERE/'child.py','--probe','--output',out],work,time.time()+175)
        except RuntimeError:
            if out.is_file(): raise RuntimeError('CPU probe diagnostic: '+out.read_text()[:2000])
            raise
        return json.loads(out.read_text())


def run_private(request):
    from .runtime import validate_request
    started=time.monotonic()
    validated=validate_request(request)
    deadline=min(validated['deadline_at'].timestamp(),time.time()+295)
    request={**request,'deadline_at':deadline}
    with tempfile.TemporaryDirectory(prefix='vqgan-private-') as temp:
        work=Path(temp); req=work/'request.json'; output=work/'output';output.mkdir()
        req.write_text(json.dumps(request))
        execute([HERE/'child.py','--request',req,'--output',output],work,deadline,gpu=True)
        png=(output/'output.png').read_bytes()
        if not 0<len(png)<=1_048_576: raise ValueError('Invalid output size')
        from PIL import Image
        with Image.open(io.BytesIO(png)) as im:
            im.load()
            if im.format!='PNG' or im.mode!='RGB' or im.size!=(256,256): raise ValueError('Invalid output PNG')
        receipt=json.loads((output/'receipt.json').read_text())
        for key in ('run_id','attempt_id','prompt','seed'):
            if receipt.get(key)!=request[key]: raise ValueError('Receipt identity mismatch')
        if receipt.get('status')!='ok' or receipt.get('parameters',{}).get('iterations')!=100 or receipt.get('timings',{}).get('iterations_completed')!=100:
            raise ValueError('Incomplete generation')
        digest=hashlib.sha256(png).hexdigest()
        if receipt.get('output_sha256')!=digest: raise ValueError('Receipt image mismatch')
        review=work/'review.json'
        execute([HERE/'safety.py','--image',output/'output.png','--root','/opt/models/laion400m/safety',
                 '--lock',HERE/'safety-lock.json','--output',review,'--deadline-at',str(deadline)],work,deadline,review=True)
        reviewed=json.loads(review.read_text())
        if reviewed.get('policy_allowed') is not True or reviewed.get('output_sha256')!=digest or (output/'output.png').read_bytes()!=png:
            raise ValueError('Output review did not accept unchanged PNG')
        receipt.update(reviewed)
        receipt['output_review']='original PNG integrity only; no image content classifier'
        receipt['total_function_seconds']=time.monotonic()-started
        return png,receipt
