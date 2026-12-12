"""One offline model per isolated worker. Queue credentials never enter this container."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import threading

folder=Path('/exchange')
model=os.environ['OLD_MODELS_MEDIA_MODEL']
device='cpu' if model=='vits' else 'cuda'
base=[sys.executable,'-m','services.workers.media_cli','--device',device]

def run(request):
    output=request.with_suffix('.result')
    child=None
    try:
        if request.stat().st_size>8192: raise ValueError()
        job=json.loads(request.read_bytes())
        limit=job['deadline']
        if not time.time()<limit<=time.time()+900 or job['params']['model']!=model: raise ValueError()
        with request.with_suffix('.output').open('xb') as target:
            child=subprocess.Popen([*base,'--deadline',str(limit)],stdin=subprocess.PIPE,stdout=target,
                                   stderr=subprocess.DEVNULL,start_new_session=True)
            child.stdin.write(json.dumps(job['params'],ensure_ascii=False).encode())
            child.stdin.close()
            while child.poll() is None:
                if not request.exists() or time.time()>limit:
                    os.killpg(child.pid,signal.SIGTERM)
                    try: child.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid,signal.SIGKILL)
                        child.wait()
                    return
                time.sleep(.25)
        if child.returncode: raise ValueError()
        if request.exists(): request.with_suffix('.output').replace(output)
    except Exception:
        if request.exists(): output.write_text('{}')
    finally:
        request.with_suffix('.output').unlink(missing_ok=True)
        request.unlink(missing_ok=True)

if __name__=='__main__':
    subprocess.run([*base,'--check',model],check=True,stdout=subprocess.DEVNULL)
    def announce():
        while True:
            (folder/'ready').touch()
            time.sleep(10)
    threading.Thread(target=announce,daemon=True).start()
    Path('/tmp/media-ready').touch()
    while True:
        for request in folder.glob('*.request'):
            run(request)
        for path in folder.glob('*.result'):
            try:
                if time.time()-path.stat().st_mtime>900: path.unlink(missing_ok=True)
            except FileNotFoundError: pass
        time.sleep(.25)
