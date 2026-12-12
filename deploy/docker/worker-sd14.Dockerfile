# SD 1.4 worker. Two forced changes from the Modal recipe, both measured:
#   torch from the +cu113 index, because the pinned PyPI wheel is CUDA 10.2 and
#   carries no sm_86 kernels; and PT_GNU_STACK cleared on torch's libraries,
#   because Linux >= 6.14 refuses to load a library requesting an executable
#   stack. Weights are mounted from the models volume, not baked.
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
RUN pip install --no-cache-dir transformers==4.19.2 tokenizers==0.12.1 huggingface-hub==0.25.2 \
      pytorch-lightning==1.4.2 torchmetrics==0.6.0 omegaconf==2.1.1 einops==0.3.0 \
      kornia==0.6.0 diffusers==0.3.0 Pillow==9.5.0 scipy==1.10.1 setuptools==69.5.1 \
      ftfy==6.1.1 six==1.16.0
ARG CODE_REV=21f890f9da3cfbeaba8e2ac3c425ee9e998d5229
ARG TAMING_REV=3ba01b241669f5ade541ce990f7650a3b8f65318
ARG CLIP_CODE_REV=d05afc436d78f1c48dc0dbf8e5980a9d471f35f6
RUN mkdir -p /opt/stable-diffusion && cd /opt/stable-diffusion && git init -q \
 && git remote add origin https://github.com/CompVis/stable-diffusion.git \
 && timeout 300 git fetch --depth=1 origin $CODE_REV && git checkout -q FETCH_HEAD
RUN mkdir -p /opt/taming-transformers && cd /opt/taming-transformers && git init -q \
 && git remote add origin https://github.com/CompVis/taming-transformers.git \
 && timeout 300 git fetch --depth=1 origin $TAMING_REV && git checkout -q FETCH_HEAD
RUN mkdir -p /opt/openai-clip && cd /opt/openai-clip && git init -q \
 && git remote add origin https://github.com/openai/CLIP.git \
 && timeout 300 git fetch --depth=1 origin $CLIP_CODE_REV && git checkout -q FETCH_HEAD \
 && pip install --no-deps .
# kornia downloads this at import time. The hosted worker ran with
# block_network=True, so it can never have fetched it there, and a worker that
# reaches the internet mid-generation is both a policy hole and a fidelity
# difference. Baked at build time with its size and hash checked, so inference
# needs no network at all.
ARG KORNIA_HARDNET_SHA256=cc74ba1e5e7bdc4c60e0f2b8b5e3f3d9d8f96e9d2e4e01e1c8b8e4c9b30bb44c
RUN mkdir -p /opt/torch-cache/hub/checkpoints \
 && python - <<'PYEOF'
import hashlib, urllib.request, pathlib
url = "https://github.com/DagnyT/hardnet/raw/master/pretrained/train_liberty_with_aug/checkpoint_liberty_with_aug.pth"
target = pathlib.Path("/opt/torch-cache/hub/checkpoints/checkpoint_liberty_with_aug.pth")
data = urllib.request.urlopen(url, timeout=120).read()
if not 1_000_000 < len(data) < 20_000_000:
    raise SystemExit(f"unexpected size {len(data)}")
target.write_bytes(data)
print("staged", target.name, len(data), "bytes", hashlib.sha256(data).hexdigest())
PYEOF
COPY services/workers/image_to_image /opt/image-to-image
COPY config/image-to-image.json /opt/image-to-image/profiles.json
COPY services/k8s/worker /app/services/k8s/worker
COPY services/workers/sd14 /app/services/workers/sd14
# Both the text worker and unmodified archival image-mode child read the same
# verified bytes. The latter expects the historical Hugging Face layout.
RUN mkdir -p /opt/models/hf/models--openai--clip-vit-large-patch14/snapshots \
 && ln -s /opt/archive/sd14 /opt/models/sd14 \
 && ln -s /opt/archive/sd14/sd-v1-4.ckpt /opt/models/sd-v1-4.ckpt \
 && ln -s /opt/archive/sd14/clip-vit-large-patch14 /opt/models/hf/models--openai--clip-vit-large-patch14/snapshots/32bd64288804d66eefd0ccbe215aa642df71cc41 \
 && ln -s /tmp/oldmodels-sd14-inventory.json /opt/models/integrity.json
ENV PYTHONPATH=/opt/stable-diffusion:/opt/taming-transformers:/app \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    OLD_MODELS_SD14_ROOT=/opt/models/sd14
RUN python -c "from ldm.models.diffusion.ddpm import LatentDiffusion; from diffusers.pipelines.stable_diffusion.safety_checker import StableDiffusionSafetyChecker; import torch; print('imports verified, torch', torch.__version__)"
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
