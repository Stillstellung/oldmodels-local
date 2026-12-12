"""Isolated CPU modes; no change to the original facade image or callable."""
import json
import os
from pathlib import Path
import time
import modal
from .edges_stage import stage
from .edges_supervisor import run_private

_root=Path(__file__).parent
if modal.is_local():
    edges_image=(modal.Image.debian_slim(python_version='3.10')
        .pip_install('numpy==2.0.2','Pillow==11.3.0')
        .pip_install('torch==2.8.0',index_url='https://download.pytorch.org/whl/cpu')
        .add_local_file(_root/'edges-lock.json','/opt/edges-lock.json',copy=True)
        .run_function(stage,kwargs={'root':'/opt/pix2pix-edges'},timeout=330,cpu=2,memory=2048)
        .env({'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'})
        .add_local_file(_root/'edges-lock.json','/root/services/workers/pix2pix/edges-lock.json')
        .add_local_python_source('services.workers.pix2pix'))
else:
    edges_image=None


def run_edges_to_volume(preset_id,source_image_id,seed,deadline_at,run_id,attempt_id,volume,source_bytes,source_sha):
    """Mount /results; secretless block_network=True CPU2/memory4096, max1/min0/retry0."""
    request={'preset_id':preset_id,'source_image_id':source_image_id,'source_image_sha256':source_sha,
             'seed':seed,'deadline_at':deadline_at,'run_id':run_id,'attempt_id':attempt_id}
    png,receipt=run_private(request,'/opt/pix2pix-edges',source_bytes)
    if time.time()>=deadline_at:raise TimeoutError('Deadline before publication')
    receipt.update({'modal_image_id':os.environ['MODAL_IMAGE_ID'],'container_digest':None,
                    'policy_version':'pix2pix-private-edges-v1','policy_allowed':True,
                    'review_status':'private hash-verified grayscale edge drawing; no image classifier'})
    destination=Path('/results')/attempt_id;destination.mkdir(exist_ok=False)
    (destination/'image.png').write_bytes(png);(destination/'receipt.json').write_text(json.dumps(receipt));volume.commit()
    return {'attempt_id':attempt_id}
