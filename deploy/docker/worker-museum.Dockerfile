FROM python:3.11-slim
RUN pip install --no-cache-dir torch==2.8.0+cpu torchvision==0.23.0+cpu --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir numpy==2.0.2 Pillow==11.3.0 easydict==1.13
COPY services/workers/museum/controls.py services/workers/museum/runtime.py \
     services/workers/museum/production_runtime.py services/workers/museum/acquire.py \
     services/workers/museum/artifact-lock.json /app/services/workers/museum/
# The models include their definitions. Fetch only the missing AttnGAN config at build time.
RUN python - <<'PY'
import hashlib
import json
from pathlib import Path
from urllib.request import urlopen

root = Path('/app/services/workers/museum')
pin = json.loads((root / 'artifact-lock.json').read_text())['attngan-coco']['config_source']
url = 'https://huggingface.co/spaces/{repo}/resolve/{revision}/{path}'.format(**pin)
with urlopen(url, timeout=60) as response:
    data = response.read(1024 * 1024)
if hashlib.sha256(data).hexdigest() != pin['sha256']:
    raise ValueError('AttnGAN config digest mismatch')
target = root / 'vendor/attngan_coco/miscc'
target.mkdir(parents=True, exist_ok=True)
(target / '__init__.py').touch()
(target / 'config.py').write_bytes(data)
PY
COPY config/museum-runtime.json /opt/museum-profiles.json
ENV OLD_MODELS_MUSEUM_BUNDLE=/opt/models/museum
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/app/services/workers PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 HOME=/tmp
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
