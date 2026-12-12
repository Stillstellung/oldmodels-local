"""Original DeepMind BigGAN-256 v2 graph, executed through TF compatibility mode."""
from functools import lru_cache
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import time
import numpy as np
from PIL import Image
from .controls import validate_parameters

ROOT=Path(__file__).resolve().parent
LOCK_BYTES=(ROOT/'artifact-lock.json').read_bytes()
LOCK=json.loads(LOCK_BYTES)


@lru_cache(maxsize=1)
def load_model():
    import tensorflow as tf
    root=Path(os.environ.get('GANBREEDER_MODEL_PATH','/models/ganbreeder'))
    for name,pin in LOCK['files'].items():
        data=(root/name).read_bytes()
        if len(data)!=pin['bytes'] or hashlib.sha256(data).hexdigest()!=pin['sha256']:
            raise ValueError('Ganbreeder checkpoint checksum mismatch')
    graph=tf.Graph()
    session=tf.compat.v1.Session(graph=graph,config=tf.compat.v1.ConfigProto(intra_op_parallelism_threads=2,inter_op_parallelism_threads=1,device_count={'GPU':0}))
    with graph.as_default():
        meta=tf.compat.v1.saved_model.loader.load(session,[],str(root))
    signature=meta.signature_def['default']
    inputs={name:graph.get_tensor_by_name(info.name) for name,info in signature.inputs.items()}
    output=graph.get_tensor_by_name(signature.outputs['default'].name)
    return session,inputs,output


def synthesize(parameters,seed,deadline_at):
    import tensorflow as tf
    validate_parameters(parameters)
    if type(seed) is not int or not 0 <= seed <= 4294967295 or time.time()>=deadline_at:
        raise ValueError('Invalid seed or expired request')
    start=time.perf_counter()
    session,inputs,output=load_model()
    loaded=time.perf_counter()
    labels=np.zeros((1,1000),dtype=np.float32)
    for item in parameters['class_weights']:labels[0,item['class_id']]=item['weight']
    remaining=deadline_at-time.time()
    if remaining<=0:raise TimeoutError('Ganbreeder deadline exceeded')
    pixels=session.run(output,{inputs['z']:np.array([parameters['latent']],np.float32),inputs['y']:labels,inputs['truncation']:.5},
        options=tf.compat.v1.RunOptions(timeout_in_ms=max(1,int(remaining*1000))))
    if pixels.shape!=(1,256,256,3) or not np.isfinite(pixels).all():raise ValueError('Invalid Ganbreeder image')
    # Original Ganbreeder byte conversion; PNG replaces the original JPEG export.
    rgb=np.uint8(np.clip((pixels[0]+1)/2*256,0,255))
    out=io.BytesIO();Image.fromarray(rgb).save(out,format='PNG');png=out.getvalue()
    receipt={'model_id':'ganbreeder','accession_id':'ganbreeder-biggan-256-v2','preset_id':'ganbreeder-256-v1',
        'code_revision':'ganbreeder-tf-cpu-v1','architecture':'biggan-256','latent_size':140,'seed':seed,'parameters':parameters,
        'measurement_kind':'measured','policy_version':'ganbreeder-v1','policy_allowed':True,'fidelity':'reconstruction',
        'checkpoint_sha256':LOCK['source_sha256'],'checkpoint_bytes':LOCK['source_bytes'],'source_revision':LOCK['source_commit'],
        'artifact_lock_sha256':hashlib.sha256(LOCK_BYTES).hexdigest(),
        'runtime_sha256':hashlib.sha256((ROOT/'runtime.py').read_bytes()).hexdigest(),
        'device':'CPU','precision':'float32','load_seconds':loaded-start,'inference_seconds':time.perf_counter()-loaded,
        'versions':{'python':platform.python_version(),'tensorflow':tf.__version__,'numpy':np.__version__},
        'output_sha256':hashlib.sha256(png).hexdigest(),'output_bytes':len(png),
        'deviations':['TensorFlow 2.15 compatibility runtime on CPU','Explicit seeded browser breeding genomes','One image per job','PNG export instead of JPEG']}
    return png,receipt
