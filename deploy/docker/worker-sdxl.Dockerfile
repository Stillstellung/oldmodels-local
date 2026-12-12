FROM python:3.11-slim
COPY services/workers/sdxl/requirements.txt /opt/requirements.txt
RUN pip install --no-cache-dir -r /opt/requirements.txt
COPY services/workers/sdxl/artifact-lock.json services/workers/sdxl/runtime.py /opt/sdxl/
COPY services/workers/sdxl_refiner/artifact-lock.json services/workers/sdxl_refiner/runtime.py /opt/sdxl-refiner/
COPY services/workers/sdxl/runtime.py /opt/sdxl-refiner/base_runtime.py
RUN mkdir -p /app/services/workers \
 && ln -s /opt/models/sdxl/model /opt/sdxl/model \
 && ln -s /opt/models/sdxl-refiner/model /opt/sdxl-refiner/model \
 && ln -s /opt/sdxl /app/services/workers/sdxl \
 && ln -s /opt/sdxl-refiner /app/services/workers/sdxl_refiner
COPY services/workers/image_to_image /opt/image-to-image
COPY config/image-to-image.json /opt/image-to-image/profiles.json
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/app/services/workers PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 HOME=/tmp
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
