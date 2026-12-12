# VQGAN+CLIP worker. Same two forced changes as SD 1.4, for the same measured
# reasons: torch from the +cu113 index because the pinned PyPI wheel is CUDA
# 10.2 and carries no sm_86 kernels, and PT_GNU_STACK cleared because Linux
# >= 6.14 refuses to load a library that requests an executable stack.
#
# The pinned source trees are baked, as the hosted recipe bakes them, because
# `validate` reads CLIP's git metadata on every prompt and the trees are a few
# megabytes. The 1.33 GB of weights are not: /opt/vqgan/checkpoints and
# /opt/vqgan/clip_weights are empty mount points the chart fills from the
# archive. They have to sit under the stage root rather than be symlinked into
# it, because runtime.py resolves every artifact relative to that root and
# refuses anything outside it.
FROM python:3.10-slim
RUN apt-get update && apt-get install -y --no-install-recommends git libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*
# --extra-index-url matters: a bare --index-url replaces PyPI and torch's build
# dependencies then fail to resolve. Modal's pip_install(index_url=) does not
# behave that way.
RUN pip install --no-cache-dir numpy==1.23.5 \
      torch==1.11.0+cu113 torchvision==0.12.0+cu113 \
      --index-url https://download.pytorch.org/whl/cu113 --extra-index-url https://pypi.org/simple
COPY services/k8s/worker/clear_execstack.py /opt/clear_execstack.py
RUN python /opt/clear_execstack.py /usr/local/lib/python3.10/site-packages/torch
# The reconstruction pins, unchanged. `==1.11.0` is satisfied by the +cu113
# build already installed, so this does not pull the CUDA 10.2 wheel back.
COPY services/workers/laion400m/requirements.txt /opt/requirements.txt
RUN pip install --no-cache-dir -r /opt/requirements.txt && pip install --no-cache-dir diffusers==0.3.0
COPY services/workers/vqgan_clip /app/services/workers/vqgan_clip
# The flat copies the credential-free child subprocess imports by PYTHONPATH,
# matching modal_runtime.py's add_local_file list exactly.
RUN mkdir -p /opt/vqgan-worker \
 && for name in runtime.py child.py supervisor.py safety.py safety_integrity.py safety-lock.json artifacts.lock.json; do \
      cp /app/services/workers/vqgan_clip/$name /opt/vqgan-worker/$name; done
RUN python -c "import sys; sys.path.insert(0,'/app'); \
from services.workers.vqgan_clip.stage import stage_sources; \
print(stage_sources('/opt/vqgan','/opt/vqgan-worker/artifacts.lock.json'))"
COPY services/workers/image_to_image /opt/image-to-image
COPY config/image-to-image.json /opt/image-to-image/profiles.json
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    TOKENIZERS_PARALLELISM=false \
    OLD_MODELS_VQGAN_ROOT=/opt/vqgan \
    OLD_MODELS_VQGAN_SAFETY_ROOT=/opt/models/sd14/safety
# An unimportable worker must fail the build, not a request forty seconds in.
RUN python -c "import sys; sys.path.insert(0,'/opt/vqgan'); sys.path.insert(0,'/opt/vqgan/CLIP'); \
import torch, clip.clip, kornia, diffusers, transformers; \
print('imports verified, torch', torch.__version__)"
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
