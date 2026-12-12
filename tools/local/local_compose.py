"""Generate a private Compose stack on stdin. Only the controller sees Docker."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from assets import IMAGES, MEDIA, ROOT, prepare, read
from native import local_env, settings

sys.path.insert(0,str(ROOT))
from services.k8s.control.registry import SPECS

APP='oldmodels/app:local'
CONTROL='oldmodels/control:local'
TEMPLATES=read('services/k8s/control/docker-workers.json')
GPU_MEDIA=MEDIA-{'musicvae','vits'}

def templates_for(names):
    requested={SPECS[m].template for m in names & IMAGES}
    if 'mega' in requested: requested.add('mini')
    return sorted(requested,key=lambda k:(k in ('mega','laion400m'),k))

def needs_gpu(models):
    return bool(models & GPU_MEDIA) or any(
        TEMPLATES[name]['gpu'] for name in templates_for(models))


def stack(home,models,port,keys,gpu='',socket_gid=0):
    images=models & IMAGES
    media=models & MEDIA
    workers=media-{'musicvae'}
    project='oldmodels-'+hashlib.sha256(str(home).encode()).hexdigest()[:10]
    volumes={'db':{},'private':{}}
    env=local_env(home,port,models)
    env.update(OLD_MODELS_DATABASE_URL='postgresql://oldmodels:'+keys['database']+'@db/oldmodels',
               OLD_MODELS_MEDIA_STORAGE='/private',OLD_MODELS_MEDIA_ROOT='/models/media',
               OLD_MODELS_MEDIA_EXCHANGE='/exchange')
    db={'image':'postgres:17-bookworm','environment':{'POSTGRES_USER':'oldmodels','POSTGRES_PASSWORD':keys['database']},
        'volumes':['db:/var/lib/postgresql/data'],
        'healthcheck':{'test':['CMD',"pg_isready","-h","127.0.0.1","-p","5432","-U","oldmodels","-d","oldmodels"],'interval':'3s','timeout':'3s','retries':30}}
    init={'image':APP,'user':'0:0','volumes':['private:/private'],'command':['chown','1000:1000','/private']}
    services={'db':db,'prepare':init,
        'migrate':{'image':APP,'environment':{'OLD_MODELS_DATABASE_URL':env['OLD_MODELS_DATABASE_URL']},
                   'command':['node','tools/operations/migrate.mjs'],'depends_on':{'db':{'condition':'service_healthy'}}}}
    deps={key:{'condition':'service_completed_successfully'} for key in ('migrate','prepare')}
    app_env=dict(env,OLD_MODELS_GENERATION_ENABLED='1' if images else '0',
        OLD_MODELS_SESSION_SECRET=keys['session'],OLD_MODELS_DISPATCH_SECRET=keys['dispatch'],
        OLD_MODELS_ENABLED_MODELS=','.join(sorted(images)))
    services['web']={'image':APP,'environment':app_env,'ports':[f'127.0.0.1:{port}:3000'],
        'depends_on':deps.copy(),'volumes':['private:/private'],'networks':['default','loopback']}
    if 'musicvae' in media:
        folder='public/audio/checkpoints/mel_2bar_small'
        services['web']['volumes'].append(str(ROOT/folder)+':/app/'+folder+':ro')
    # The asset volume is a read-only bind. Job inputs use a separate volume
    # with per-attempt subpaths so workers cannot see another user's files.
    if images:
        volumes.update(models={'name':project+'-models','driver':'local','driver_opts':
            {'type':'none','o':'bind','device':str(home/'models')}},results={'name':project+'-results'})
        init['volumes'].append('results:/results')
        init['command']=['sh','-ec','chown 1000:1000 /private && chown 65534:65534 /results']
        app_env.update(OLD_MODELS_MODAL_SERVICE_TOKEN=keys['service'],
                       OLD_MODELS_MODAL_SERVICE_URL='http://control:8443/',OLD_MODELS_EXPECTED_GPU=gpu)
        services['control']={'image':CONTROL,'group_add':[str(socket_gid)],'user':'65534:65534',
            'depends_on':{'prepare':deps['prepare']},
            'environment':{'OLD_MODELS_JOB_DRIVER':'docker','OLD_MODELS_MODAL_SERVICE_TOKEN':keys['service'],
                'OLD_MODELS_ENABLED_MODELS':app_env['OLD_MODELS_ENABLED_MODELS'],
                'OLD_MODELS_RUNTIME_PROFILE':env['OLD_MODELS_RUNTIME_PROFILE'],
                'OLD_MODELS_TOKENIZER_DIR':'/opt/models/sd14/clip-vit-large-patch14',
                'OLD_MODELS_MODELS_VOLUME':project+'-models','OLD_MODELS_RESULTS_VOLUME':project+'-results'},
            'volumes':['/var/run/docker.sock:/var/run/docker.sock','models:/opt/models:ro','results:/results']}
        services['control']['healthcheck']={
            'test':['CMD','python','-c',"from urllib.request import urlopen; urlopen('http://127.0.0.1:8443/healthz',timeout=2).close()"],
            'interval':'5s','timeout':'3s','retries':12,'start_period':'30s'}
        services['web']['depends_on']['control']={'condition':'service_healthy'}
    queue={'image':APP,'command':['node','--experimental-strip-types','services/media/worker.mjs'],
        'environment':dict(env,OLD_MODELS_DISPATCH_SECRET=keys['dispatch']),'volumes':['private:/private'],'depends_on':deps.copy()}
    # The queue checks each inbox heartbeat independently, so one failed worker cannot block the rest.
    services['queue']=queue
    for name in sorted(workers):
        inbox='inbox-'+name
        volumes[inbox]={}
        init['volumes'].append(inbox+':/exchange/'+name)
        if init['command'][0]!='sh':
            init['command']=['sh','-ec','chown 1000:1000 /private']
        # A volume may survive a restart. Only a worker that completes preflight can announce readiness.
        init['command'][2]+=f' && rm -f /exchange/{name}/ready && chown 1000:1000 /exchange/{name}'
        queue['volumes'].append(inbox+':/exchange/'+name)
        service={'image':'oldmodels/media-'+name+':local','network_mode':'none','user':'1000:1000',
            'entrypoint':['python3','/app/media_sidecar.py'],'working_dir':'/app',
            'environment':{'OLD_MODELS_MEDIA_MODEL':name,'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1','HOME':'/tmp'},
            'volumes':[inbox+':/exchange',str(home/'models/media')+':/models/media:ro'],
            'depends_on':{'prepare':deps['prepare']},'security_opt':['no-new-privileges:true'],'cap_drop':['ALL'],
            'healthcheck':{'test':['CMD','test','-f','/tmp/media-ready'],'start_period':'10m',
                           'interval':'5s','timeout':'3s','retries':3}}
        if name in GPU_MEDIA: service['gpus']='all'
        services['media-'+name]=service
    return {'name':project,'services':services,'volumes':volumes,'networks':{'default':{'internal':True},'loopback':{}}}

def docker(args,home,models):
    if not shutil.which('docker'): raise ValueError('Docker Engine and Compose are required for this mode.')
    def call(*cmd,**opts): return subprocess.run(['docker',*cmd],cwd=ROOT,check=True,**opts)
    names=templates_for(models)
    if args.action=='install':
        call('compose','version')
        call('pull','postgres:17-bookworm')
        for name,tag in [('app',APP)]+([('control',CONTROL)] if names else []):
            call('build','-f','deploy/docker/'+name+'.Dockerfile','-t',tag,'.')
        experimental={SPECS[m].template for m in args.experimental_gpu}
        for name in names:
            path='deploy/docker/worker-'+name+'.Dockerfile'
            if not (ROOT/path).is_file(): raise ValueError('No tested build recipe for '+name)
            extra=['--build-arg','OLD_MODELS_EXPERIMENTAL_CUDA=1'] if name in experimental & {'disco','laion400m'} else []
            call('build','-f',path,'-t',TEMPLATES[name]['image'],*extra,'.')
        for name in sorted(models&MEDIA-{'musicvae'}):
            call('build','-f','deploy/docker/media.Dockerfile','--target',name,'-t','oldmodels/media-'+name+':local','.')
        return
    socket_gid=0
    gpu=''
    if args.action=='start':
        (home/'models').mkdir(exist_ok=True)
        for name in sorted(models): prepare(name,home,verify=True)
        if 'musicvae' in models:
            os.chmod(ROOT/'public/audio/checkpoints/mel_2bar_small',0o755)
        if names:
            socket_gid=Path('/var/run/docker.sock').stat().st_gid
        if needs_gpu(models):
            gpu=subprocess.check_output(['nvidia-smi','--query-gpu=name','--format=csv,noheader'],text=True).splitlines()[0].strip()
        for folder,_,_ in os.walk(home/'models'):
            os.chmod(folder,0o755)
        for name in names:
            call('image','inspect',TEMPLATES[name]['image'],stdout=subprocess.DEVNULL)
    config=stack(home,models,args.port,settings(home),gpu,socket_gid)
    if args.experimental_gpu:
        for service in ('web','control'):
            config['services'][service]['environment']['OLD_MODELS_EXPERIMENTAL_GPU_MODELS']=','.join(sorted(args.experimental_gpu))
    action=['up','-d','--pull','never','--remove-orphans'] if args.action=='start' else ['down','--remove-orphans']
    call('compose','-f','-',*action,input=json.dumps(config).encode())
