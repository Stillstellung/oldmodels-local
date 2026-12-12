# CPU worker for the numpy/Pillow family: DRAW, the original VAE, and both
# texture-synthesis algorithms. Transcribed from services/workers/early_neural
# and services/workers/texture, which share one modal.Image recipe:
# debian_slim(python 3.11) + numpy 2.0.2 + Pillow 11.3.0, weights added as files.
#
# Weights are supplied by the verified read-only model volume.
FROM python:3.11-slim
RUN pip install --no-cache-dir numpy==2.0.2 Pillow==11.3.0
# Layout from early_neural/modal_runtime.py:15-19 and texture/modal_runtime.py:16,
# which both load by absolute path.
COPY services/workers/draw/runtime.py services/workers/draw/artifact-lock.json /opt/early/draw/
COPY services/workers/vae/runtime.py services/workers/vae/artifact-lock.json /opt/early/vae/
RUN ln -s /opt/models/draw/weights.npz /opt/early/draw/weights.npz \
 && ln -s /opt/models/vae/weights.tar.gz /opt/early/vae/weights.tar.gz
COPY services/workers/texture/runtime.py /opt/texture/runtime.py
COPY services/workers/draw /app/services/workers/draw
COPY services/workers/vae /app/services/workers/vae
COPY services/workers/texture /app/services/workers/texture
COPY services/workers/early_neural /app/services/workers/early_neural
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0
RUN mkdir -p /results && chown 65534:65534 /results
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
