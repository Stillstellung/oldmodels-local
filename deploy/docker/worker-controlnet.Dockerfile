FROM python:3.11-slim
COPY services/workers/sdxl/requirements.txt /opt/requirements.txt
RUN pip install --no-cache-dir -r /opt/requirements.txt opencv-python-headless==4.11.0.86
COPY services/workers/controlnet/artifact-lock*.json services/workers/controlnet/runtime.py /opt/controlnet/
RUN mkdir -p /app/services/workers \
 && ln -s /opt/controlnet /app/services/workers/controlnet \
 && ln -s /opt/models/controlnet/base /opt/controlnet/base \
 && ln -s /opt/models/controlnet/controlnet /opt/controlnet/controlnet \
 && ln -s /opt/models/controlnet/qr-monster /opt/controlnet/qr-monster
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/app/services/workers PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 HOME=/tmp
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
