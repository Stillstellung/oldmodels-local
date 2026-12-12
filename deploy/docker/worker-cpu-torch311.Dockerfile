# CPU worker for the torch 2.8 / python 3.11 family: BigGAN-deep 512.
# Transcribed from services/workers/biggan/modal_runtime.py:11-21. Separate from
# the 3.10 image because this stack also needs scipy, which the GAN's truncated
# normal sampling uses.
FROM python:3.11-slim
RUN pip install --no-cache-dir torch==2.8.0+cpu \
      --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple \
 && pip install --no-cache-dir numpy==2.0.2 scipy==1.15.3 Pillow==11.3.0
ENV BIGGAN_WEIGHTS_PATH=/opt/models/biggan/pytorch_model_512.bin \
    BIGGAN_CONFIG_PATH=/opt/models/biggan/config.json
# Layout from modal_runtime.py:17-18: the upstream model code sits at /opt/biggan
# and is imported via PYTHONPATH=/opt, with its own digests pinned in the lock.
COPY services/workers/biggan/__init__.py services/workers/biggan/runtime.py \
     services/workers/biggan/model.py services/workers/biggan/config.py \
     services/workers/biggan/artifact-lock.json services/workers/biggan/LICENSE.upstream /opt/biggan/
COPY services/workers/biggan /app/services/workers/biggan
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/opt OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 \
    PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0
RUN mkdir -p /results && chown 65534:65534 /results
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
