"""Private VQGAN worker image/helper; root service owns queue and deployment."""
from pathlib import Path
import json
import os
import time
import modal

HERE=Path(__file__).resolve().parent
if modal.is_local():
    # Reuse the already built Python3.10/Torch1.11 reconstruction dependency image.
    from services.workers.laion400m.modal_image import image as base_image
    from .stage import stage
    image=(base_image.pip_install('diffusers==0.3.0')
           .add_local_file(str(HERE/'artifacts.lock.json'),'/opt/vqgan-worker/artifacts.lock.json',copy=True)
           .run_function(stage,kwargs={'root':'/opt/vqgan','lock_path':'/opt/vqgan-worker/artifacts.lock.json'},
                         timeout=600,cpu=2,memory=2048))
    for name in ('runtime.py','child.py','supervisor.py','safety.py','safety_integrity.py','safety-lock.json'):
        image=image.add_local_file(str(HERE/name),'/opt/vqgan-worker/'+name,copy=True)
    image=image.add_local_python_source('services.workers.vqgan_clip',copy=True)
else:
    image=None


def run_to_volume(prompt,seed,deadline_at,run_id,attempt_id,volume):
    from .supervisor import run_private
    png,receipt=run_private({'prompt':prompt,'seed':seed,'deadline_at':deadline_at,'run_id':run_id,'attempt_id':attempt_id})
    if time.time()>=deadline_at: raise TimeoutError('Deadline before publication')
    receipt.update({'preset_id':'vqgan-clip-imagenet-256-100-v1','modal_image_id':os.environ.get('MODAL_IMAGE_ID'),
                    'container_digest':None,'runtime_profile_id':'vqgan-clip-torch111-v1'})
    out=Path('/results')/attempt_id;out.mkdir(parents=True,exist_ok=False)
    (out/'image.png').write_bytes(png);(out/'receipt.json').write_text(json.dumps(receipt))
    if time.time()>=deadline_at: raise TimeoutError('Deadline before commit')
    volume.commit()
    return {'attempt_id':attempt_id,'stored':True}
