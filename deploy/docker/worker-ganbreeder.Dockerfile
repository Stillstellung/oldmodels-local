FROM python:3.10-slim
RUN pip install --no-cache-dir tensorflow-cpu==2.15.1 numpy==1.26.4 Pillow==11.3.0
ENV GANBREEDER_MODEL_PATH=/opt/models/ganbreeder TF_ENABLE_ONEDNN_OPTS=0 TF_CPP_MIN_LOG_LEVEL=2
COPY services/workers/ganbreeder /app/services/workers/ganbreeder
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/app/services/workers PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 HOME=/tmp
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
