"""Future shared-service CPU image/helper; importing does not deploy or infer."""
import json
import os
from pathlib import Path
import time
import modal
from .stage import stage
from .supervisor import run_private

if modal.is_local():
    image = (modal.Image.debian_slim(python_version='3.10')
        .pip_install('numpy==2.0.2', 'Pillow==11.3.0')
        .pip_install('torch==2.8.0', index_url='https://download.pytorch.org/whl/cpu')
        # Fetch public author artifacts directly at build time; upload no local checkpoint.
        .run_function(stage, kwargs={'root': '/opt/pix2pix'}, timeout=120, cpu=2, memory=2048)
        .env({'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1'})
        .add_local_dir(Path(__file__).parent / 'sources', '/opt/pix2pix-sources')
        .add_local_file(Path(__file__).parent / 'AUTHOR-LICENSE.txt', '/opt/pix2pix/AUTHOR-LICENSE.txt')
        .add_local_file(Path(__file__).resolve().parents[3] / 'public/sources/pix2pix/palette.json', '/opt/pix2pix/palette.json')
        .add_local_python_source('services.workers.pix2pix'))
else:
    image = None


def run_to_volume(source_image_id, seed, deadline_at, run_id, attempt_id, volume, source_bytes=None, source_sha=None):
    """Caller must use a secretless, block_network=True CPU function mounted at /results."""
    request = {'source_image_id': source_image_id, 'seed': seed, 'deadline_at': deadline_at,
        'run_id': run_id, 'attempt_id': attempt_id}
    drawn = source_image_id.startswith('upload-')
    if drawn: request['source_image_sha256'] = source_sha
    elif source_bytes is not None or source_sha is not None: raise ValueError('Unexpected fixed source bytes')
    png, receipt = run_private(request, '/opt/pix2pix', source_dir='/opt/pix2pix-sources', source_bytes=source_bytes)
    if time.time() >= deadline_at: raise TimeoutError('Deadline before volume publication')
    receipt['modal_image_id'] = os.environ['MODAL_IMAGE_ID']
    receipt['container_digest'] = None
    receipt.update({'policy_version': 'pix2pix-drawn-labels-v1' if drawn else 'pix2pix-fixed-source-v1', 'policy_allowed': True,
        'review_status': 'private hash-verified facade palette only; no image classifier' if drawn else 'fixed hash-verified source only; no image classifier'})
    destination = Path('/results') / attempt_id
    destination.mkdir(exist_ok=False)
    (destination / 'image.png').write_bytes(png)
    (destination / 'receipt.json').write_text(json.dumps(receipt))
    volume.commit()
    return {'attempt_id': attempt_id}
