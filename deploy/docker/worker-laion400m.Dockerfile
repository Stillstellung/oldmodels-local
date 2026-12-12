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
COPY services/workers/laion400m/staging.py services/workers/laion400m/run.py \
     services/workers/laion400m/runtime.py services/workers/laion400m/safety.py \
     services/workers/laion400m/safety-lock.json /opt/worker/
RUN mkdir -p /opt/sources /app/services/workers && cd /opt/sources \
 && ln -s /opt/worker /app/services/workers/laion400m \
 && for pair in CompVis/latent-diffusion:CODE_REV CompVis/taming-transformers:TAMING_REV openai/CLIP:CLIP_REV; do \
      repo=${pair%:*}; name=${repo#*/}; if [ "$name" = CLIP ]; then name=openai-clip; fi; \
      rev=$(cd /opt/worker && python -c "import staging; print(staging.${pair#*:})") \
      && git init -q "$name" \
      && timeout 180 git -C "$name" fetch --depth=1 "https://github.com/$repo.git" "$rev" \
      && git -C "$name" checkout -q FETCH_HEAD \
      && test "$(git -C "$name" rev-parse HEAD)" = "$rev" || exit 1; done
COPY services/k8s/worker /app/services/k8s/worker
COPY services/workers/image_to_image /opt/image-to-image
COPY config/image-to-image.json /opt/image-to-image/profiles.json
ENV PYTHONPATH=/app:/opt/worker PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 TOKENIZERS_PARALLELISM=false
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
