# Default to the historical T4 wheels. CUDA 11.3 requires explicit opt-in
# at both build and execution, with a separate receipt identity.
FROM python:3.10-slim
RUN apt-get update && apt-get install -y --no-install-recommends git libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*
ARG OLD_MODELS_EXPERIMENTAL_CUDA=0
ENV OLD_MODELS_EXPERIMENTAL_CUDA=${OLD_MODELS_EXPERIMENTAL_CUDA}
COPY services/k8s/worker/clear_execstack.py /opt/clear_execstack.py
COPY services/workers/laion400m/requirements.txt /opt/requirements.txt
RUN if [ "$OLD_MODELS_EXPERIMENTAL_CUDA" = 1 ]; then \
        pip install --no-cache-dir numpy==1.23.5 torch==1.11.0+cu113 torchvision==0.12.0+cu113 \
            --index-url https://download.pytorch.org/whl/cu113 --extra-index-url https://pypi.org/simple \
        && python /opt/clear_execstack.py /usr/local/lib/python3.10/site-packages/torch; \
    else test "$OLD_MODELS_EXPERIMENTAL_CUDA" = 0; fi \
 && pip install --no-cache-dir -r /opt/requirements.txt diffusers==0.3.0
COPY services/workers/disco /app/services/workers/disco
# /opt/disco is what runtime.py and child.py address by absolute path, matching
# build_image.py's add_local_dir. Evidence and tests are excluded there and are
# excluded here for the same reason: they are not part of the worker.
RUN cp -r /app/services/workers/disco /opt/disco \
 && rm -rf /opt/disco/evidence /opt/disco/tests /opt/disco/__pycache__ \
 && find /opt/disco -name '__pycache__' -type d -prune -exec rm -rf {} + \
 && find /opt/disco -name '*.pyc' -delete
COPY services/workers/image_to_image /opt/image-to-image
COPY config/image-to-image.json /opt/image-to-image/profiles.json
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/opt/disco \
    PYTHONNOUSERSITE=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    TOKENIZERS_PARALLELISM=false
# An unimportable worker must fail the build, not a request forty seconds in.
# Through the same sys.path child.py builds, because the vendored trees are the
# only place guided_diffusion and clip exist.
RUN python -c "import sys; \
[sys.path.insert(0, '/opt/disco/vendor/' + d) for d in ('guided-diffusion', 'CLIP', 'ResizeRight')]; \
import torch, torchvision, diffusers, transformers, clip, guided_diffusion, resize_right; \
import inference_core, still_core, presets, request, integrity; \
print('imports verified, torch', torch.__version__)"
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
