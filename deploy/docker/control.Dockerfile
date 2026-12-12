# The provider control plane. CPU only: it validates prompts in-process and
# creates Jobs, and never runs a model itself.
FROM python:3.10-slim
WORKDIR /app
COPY services/k8s/control/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY services/k8s/control ./control
# Doubles as the artifact-fetch image: the pins live in the repository, so the
# fetcher never invents a URL or a hash.
COPY tools/archive ./tools/archive
COPY docs/archive ./docs/archive
COPY services/workers/vqgan_clip/artifacts.lock.json ./services/workers/vqgan_clip/artifacts.lock.json
# Read for one constant: where DALL-E Mini's worker expects the word-frequency
# asset, which is not where the recovery plan puts it.
COPY services/workers/dalle_mini/word_stage.py ./services/workers/dalle_mini/word_stage.py
# The DeepDream network manifest is the same file the frontend offers from, so
# admission validates layers and sizes against the menu the visitor saw.
COPY services/workers/deepdream/networks.py ./services/workers/deepdream/
COPY public/sources/deepdream/networks.json ./public/sources/deepdream/networks.json
COPY services/workers/ganbreeder/controls.py ./services/workers/ganbreeder/controls.py
COPY services/workers/controlnet/runtime.py ./services/workers/controlnet/runtime.py
COPY services/workers/museum/controls.py ./services/workers/museum/controls.py
COPY services/workers/laion400m/staging.py services/workers/laion400m/*lock.json ./services/workers/laion400m/
COPY services/workers/ganbreeder/artifact-lock.json ./services/workers/ganbreeder/
COPY services/workers/controlnet/artifact-lock*.json ./services/workers/controlnet/
COPY services/workers/museum/artifact-lock.json ./services/workers/museum/
COPY services/workers/sdxl/artifact-lock.json ./services/workers/sdxl/
COPY services/workers/sdxl_refiner/artifact-lock.json ./services/workers/sdxl_refiner/
COPY services/workers/biggan/artifact-lock.json ./services/workers/biggan/
COPY services/workers/vae/artifact-lock.json ./services/workers/vae/
COPY services/workers/draw/artifact-lock.json ./services/workers/draw/
COPY services/workers/pix2pix/stage.py services/workers/pix2pix/edges-lock.json ./services/workers/pix2pix/
COPY services/workers/stylegan/artifact-lock.json ./services/workers/stylegan/
COPY services/workers/dalle_mini/artifact-files.json ./services/workers/dalle_mini/
COPY config/dalle-mega-artifact-files.json ./config/dalle-mega-artifact-files.json
COPY public/sources/stylegan/domains.json ./public/sources/stylegan/domains.json
RUN mkdir /results && chown 65534:65534 /results
ENV PYTHONPATH=/app/control:/app PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    OLD_MODELS_TOKENIZER_DIR=/opt/models/sd14/clip-vit-large-patch14
USER 65534:65534
EXPOSE 8443
ENTRYPOINT ["python", "/app/control/main.py"]
