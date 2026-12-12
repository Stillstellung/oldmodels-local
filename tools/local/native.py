"""Single-machine runtime for browser models and opt-in native Python workers."""
from __future__ import annotations
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
from assets import MEDIA, NATIVE_MEDIA, ROOT, prepare

def binary(name):
    found=shutil.which(name)
    if found: return found
    for pattern in ('/opt/homebrew/opt/postgresql@*/bin','/usr/local/opt/postgresql@*/bin','/usr/lib/postgresql/*/bin'):
        for folder in sorted(Path('/').glob(pattern.lstrip('/')), reverse=True):
            if (folder/name).is_file(): return str(folder/name)
    raise ValueError('Missing '+name+'. Install PostgreSQL 17 or add its bin folder to PATH.')

def run(args,env=None,**kwargs):
    return subprocess.run(args,check=True,env=env,cwd=ROOT,**kwargs)

def settings(home):
    path=home/'local.json'
    if not path.exists():
        with path.open('x') as stream:
            os.chmod(path,0o600)
            json.dump({k:secrets.token_hex(32) for k in ('session','database','service','dispatch')},stream)
    return json.loads(path.read_text())

def local_env(home,port,enabled):
    return {'LOCAL_SINGLE_USER':'1','OLD_MODELS_RUNTIME_PROFILE':'kubernetes-ampere',
            'OLD_MODELS_UNMETERED':'1','OLD_MODELS_PROVIDER_BILLING':'none',
            'OLD_MODELS_ORIGIN':'http://127.0.0.1:'+str(port),'NEXT_TELEMETRY_DISABLED':'1',
            'OLD_MODELS_MEDIA_ENABLED':'1','OLD_MODELS_MEDIA_PROVIDER':'local',
            'OLD_MODELS_MEDIA_MODELS':','.join(sorted(set(enabled)&MEDIA)),
            'OLD_MODELS_MEDIA_ROOT':str(home/'models/media'),'OLD_MODELS_MEDIA_STORAGE':str(home/'private')}

def stop_native(home):
    """Request shutdown only from the local launcher holding this home's lock."""
    import fcntl
    import time
    path=home/'launcher.lock'
    if not path.is_file():
        print('Old Models Local is stopped.')
        return
    with path.open('r+b',buffering=0) as control:
        try:
            fcntl.flock(control,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            control.write(b'stop')
            for _ in range(300):
                try:
                    fcntl.flock(control,fcntl.LOCK_EX|fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    time.sleep(.1)
            else: raise ValueError('Still stopping. Check the launch terminal.')
    print('Old Models Local is stopped.')

def native(args,home,models):
    if args.action!='start':
        return run_native(args,home,models,None)
    import fcntl
    # A stop command marks the locked file. It never signals an unrelated PID.
    with (home/'launcher.lock').open('a+b') as control:
        try: fcntl.flock(control,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: raise ValueError('An instance already owns this local data folder.') from None
        control.truncate(0)
        return run_native(args,home,models,control)

def run_native(args,home,models,control):
    if models-NATIVE_MEDIA:
        raise ValueError('Use Docker for server-side image workers. Browser DRAW, VAE and textures are included by default.')
    if any(ROOT.glob('.env*')):
        raise ValueError('Native mode needs a clean checkout without hosted environment files.')
    clean={k:os.environ[k] for k in ('PATH','HOME','LANG','TMPDIR','USER','LC_ALL') if k in os.environ}
    if args.action=='install':
        for audio in sorted(models & {'vits','musicgen','audioldm','riffusion'}):
            run([sys.executable,'tools/local/prepare_'+audio+'.py',str(home/'runtimes'/audio)],env=clean)
        if models & {'modelscope','text2video-zero'}:
            target=home/'runtimes/modelscope'
            if not (target/'pyvenv.cfg').is_file():
                if target.exists() and any(target.iterdir()): raise ValueError('Expected an empty runtime directory')
                run(['uv','venv','--python','3.11',str(target)],env=clean)
            run(['uv','pip','install','--python',str(target/'bin/python'),
                 'torch==2.8.0','torchvision==0.23.0','diffusers==0.33.1','transformers==4.49.0',
                 'accelerate==1.10.1','huggingface-hub==0.34.4','safetensors==0.6.2',
                 'numpy==1.26.4','Pillow==11.3.0'],env=clean)
        if not (ROOT/'node_modules/next').exists(): run(['npm','ci'],env=clean)
        run(['npm','run','build'],env={**clean,'NEXT_TELEMETRY_DISABLED':'1','NEXT_PUBLIC_BASE_PATH':''})
        return
    if not (ROOT/'.next/BUILD_ID').is_file():
        raise ValueError('Run ./oldmodels install --native first.')
    if args.port==args.db_port: raise ValueError('Choose different app and database ports.')
    for port in (args.port,args.db_port):
        with socket.socket() as sock:
            try: sock.bind(('127.0.0.1',port))
            except OSError: raise ValueError('Local port '+str(port)+' is busy. Choose another port.') from None
    # A missing optional checkpoint must not take the rest of the library offline.
    verified=set()
    for name in sorted(models):
        # Other workers validate all staged files in their isolated --check below.
        if name!='musicvae':
            verified.add(name)
            continue
        try:
            prepare(name,home,verify=True)
            verified.add(name)
        except (ValueError,OSError):
            print(name+': unavailable. Check files with ./oldmodels verify '+name,file=sys.stderr)
    models=verified
    keys=settings(home)
    env=clean.copy()
    env.update(local_env(home,args.port,models))
    env.update(OLD_MODELS_DATABASE_URL='postgresql://oldmodels:'+keys['database']+'@127.0.0.1:'+str(args.db_port)+'/postgres',
               OLD_MODELS_SESSION_SECRET=keys['session'],OLD_MODELS_DISPATCH_SECRET=keys['dispatch'],
               OLD_MODELS_GENERATION_ENABLED='0',NODE_ENV='production')
    if models-{'musicvae'}:
        workers={}
        for model in sorted(models-{'musicvae'}):
            if os.fstat(control.fileno()).st_size: return
            runtime='modelscope' if model=='text2video-zero' else model
            python=args.python or home/'runtimes'/runtime/'bin/python'
            if not python.is_file():
                print(model+': missing native runtime. Install it or specify --python.',file=sys.stderr)
                continue
            device='cpu' if model=='vits' or (model=='audioldm' and sys.platform=='darwin') else args.device or ('mps' if sys.platform=='darwin' else 'cuda')
            executable=str(python.expanduser().absolute())
            try:
                run([executable,'-m','services.workers.media_cli','--check',model,'--device',device],
                    env=clean | {'OLD_MODELS_MEDIA_ROOT':env['OLD_MODELS_MEDIA_ROOT']},stdout=subprocess.DEVNULL)
            except (subprocess.CalledProcessError,OSError):
                print(model+': preflight failed on '+device+'. Disabled for this session.',file=sys.stderr)
                continue
            print(model+': ready on '+device,flush=True)
            workers[model]=dict(python=executable,device=device)
        env['OLD_MODELS_NATIVE_WORKERS']=json.dumps(workers)
        env['OLD_MODELS_MEDIA_MODELS']=','.join(sorted(set(workers) | (models & {'musicvae'})))
    if os.fstat(control.fileno()).st_size: return
    pg=home/'postgres'
    if not pg.exists():
        run([binary('initdb'),'-U','oldmodels','-D',str(pg),'-A','scram-sha-256','--pwfile=/dev/stdin','--locale=C','-E','UTF8'],
            input=(keys['database']+'\n').encode(),stdout=subprocess.DEVNULL)
    ctl=[binary('pg_ctl'),'-D',str(pg),'-w']
    options='-h 127.0.0.1 -p '+str(args.db_port)+" -k ''"
    run([*ctl,'-o',options,'-l',str(home/'postgres.log'),'start'])
    children=[]
    try:
        run(['node','tools/operations/migrate.mjs'],env=env,stdout=subprocess.DEVNULL)
        def stop(*_): raise KeyboardInterrupt()
        signal.signal(signal.SIGTERM,stop)
        children.append(subprocess.Popen(['node','--experimental-strip-types','services/media/worker.mjs'],cwd=ROOT,env=env))
        app=subprocess.Popen(['node_modules/.bin/next','start','--hostname','127.0.0.1','--port',str(args.port)],cwd=ROOT,env=env)
        children.append(app)
        print('Opening Old Models Local at '+env['OLD_MODELS_ORIGIN'],flush=True)
        while app.poll() is None:
            if os.fstat(control.fileno()).st_size: break
            if children[0].poll() is not None: raise ValueError('The media worker stopped')
            try: app.wait(timeout=1)
            except subprocess.TimeoutExpired: pass
        if app.returncode: raise ValueError('The application stopped')
    except KeyboardInterrupt:
        pass
    finally:
        for child in children:
            if child.poll() is None: child.terminate()
        for child in children:
            try: child.wait(timeout=12)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        run([*ctl,'-m','fast','stop'])
