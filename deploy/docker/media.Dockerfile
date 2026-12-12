# syntax=docker/dockerfile:1
# One CLI process per attempt. Build only a selected --target <model-id>.
# Learned parameters live in a separate, read-only /models/media mount.
FROM scratch AS source
COPY tools/local/media_sidecar.py /media_sidecar.py
COPY services/__init__.py /services/
COPY services/workers/__init__.py services/workers/media_cli.py services/workers/media_controls.py services/workers/media-presets.json /services/workers/
COPY services/workers/audio/*.py services/workers/audio/artifact-lock.json /services/workers/audio/
COPY services/workers/audio/vendor /services/workers/audio/vendor
COPY services/workers/video/*.py /services/workers/video/
COPY services/workers/video/modelscope/*.py /services/workers/video/modelscope/
COPY services/workers/video/cogvideo/*.py /services/workers/video/cogvideo/
COPY config/audio-extra-artifact-lock.json config/video-artifact-lock.json config/video-modelscope-lock.json config/video-cogvideo-lock.json /config/

FROM python:3.10-slim-bookworm AS audio
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ffmpeg libsndfile1 && rm -rf /var/lib/apt/lists/*
RUN python -m pip install pip==24.0 setuptools==68.2.2 wheel==0.41.2
ENTRYPOINT ["python", "-m", "services.workers.media_cli"]

FROM audio AS vits
ENV OLD_MODELS_MEDIA_MODEL=vits
RUN apt-get update && apt-get install -y --no-install-recommends espeak && rm -rf /var/lib/apt/lists/*
RUN python -m pip install torch==2.5.1+cpu --index-url https://download.pytorch.org/whl/cpu && \
    python -m pip install numpy==1.23.5 scipy==1.10.1 phonemizer==2.2.1 Unidecode==1.1.1 Cython==0.29.36
COPY --from=source / /app/
RUN cd services/workers/audio/vendor/vits/monotonic_align && mkdir -p monotonic_align && python setup.py build_ext --inplace
USER 10001:10001

FROM audio AS riffusion
ENV OLD_MODELS_MEDIA_MODEL=riffusion
RUN python -m pip install torch==1.13.1+cu117 torchaudio==0.13.1+cu117 --extra-index-url https://download.pytorch.org/whl/cu117 && \
    python -m pip install numpy==1.23.5 scipy==1.10.1 diffusers==0.12.1 transformers==4.26.1 huggingface-hub==0.20.3 \
    accelerate==0.16.0 Pillow==9.5.0 pydub==0.25.1 safetensors==0.4.5
COPY --from=source / /app/
USER 10001:10001

FROM audio AS extra
RUN python -m pip install torch==2.1.0 torchaudio==2.1.0 torchvision==0.16.0 --index-url https://download.pytorch.org/whl/cu121 && \
    python -m pip install numpy==1.26.4 scipy==1.11.4 transformers==4.35.2 huggingface-hub==0.20.3 librosa==0.10.2.post1 \
    soundfile==0.12.1 einops==0.7.0 PyYAML==6.0.2 ftfy==6.2.3

FROM extra AS audioldm
ENV OLD_MODELS_MEDIA_MODEL=audioldm
RUN python -m pip install torchlibrosa==0.1.0 timm==0.9.12 progressbar==2.5 pandas==2.1.4 chardet==5.2.0
COPY --from=source / /app/
USER 10001:10001

FROM extra AS musicgen
ENV OLD_MODELS_MEDIA_MODEL=musicgen
RUN python -m pip install av==12.3.0 xformers==0.0.22.post7 torchtext==0.16.0 flashy==0.0.2 hydra-core==1.3.2 \
    hydra-colorlog==1.2.0 julius==0.2.7 num2words==0.5.13 sentencepiece==0.2.0 spacy==3.7.6 demucs==4.0.1 \
    encodec==0.1.1 torchmetrics==1.3.2 protobuf==4.25.3 torchdiffeq==0.2.4 pesq==0.0.4 pystoi==0.4.1 click==8.1.8
COPY --from=source / /app/
USER 10001:10001

FROM python:3.11-slim-bookworm AS short-video
ENV PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 HOME=/tmp
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN python -m pip install torch==2.8.0 torchvision==0.23.0 diffusers==0.33.1 transformers==4.49.0 accelerate==1.10.1 \
    huggingface-hub==0.34.4 safetensors==0.6.2 numpy==1.26.4 Pillow==11.3.0
COPY --from=source / /app/
USER 10001:10001
ENTRYPOINT ["python", "-m", "services.workers.media_cli"]

FROM short-video AS text2video-zero
ENV OLD_MODELS_MEDIA_MODEL=text2video-zero

FROM short-video AS modelscope
ENV OLD_MODELS_MEDIA_MODEL=modelscope

# A separate, opt-in A100 build with pinned legacy sources and a child venv.
FROM nvidia/cuda:11.7.1-cudnn8-devel-ubuntu22.04 AS cogvideo
ENV OLD_MODELS_MEDIA_MODEL=cogvideo PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 DEBIAN_FRONTEND=noninteractive \
    DS_BUILD_OPS=0 TORCH_CUDA_ARCH_LIST=8.0 MAX_JOBS=2 OMP_NUM_THREADS=4 MKL_NUM_THREADS=4
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip python3-venv ca-certificates \
    ffmpeg git build-essential libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
RUN python3 -m pip install numpy==1.26.4 Pillow==11.3.0 && python3 -m venv /opt/cogvideo-venv && \
    /opt/cogvideo-venv/bin/pip install pip==24.0 setuptools==68.2.2 wheel==0.41.2 numpy==1.23.5 && \
    /opt/cogvideo-venv/bin/pip install torch==1.13.1+cu117 torchvision==0.14.1+cu117 --extra-index-url https://download.pytorch.org/whl/cu117 && \
    /opt/cogvideo-venv/bin/pip install deepspeed==0.7.7 transformers==4.21.3 tokenizers==0.12.1 datasets==2.4.0 pyarrow==10.0.1 \
    huggingface-hub==0.9.1 fsspec==2022.8.2 sentencepiece==0.1.97 protobuf==3.18.3 tensorboardX==2.5.1 Pillow==9.5.0 \
    einops==0.4.1 pydantic==1.10.12 requests==2.31.0 filelock==3.12.4 tqdm==4.66.1 packaging==23.1 opencv-python-headless==4.6.0.66
COPY --from=source / /app/
COPY config/video-cogvideo-lock.json /opt/cogvideo/artifact-lock.json
RUN python3 -c 'from services.workers.video.cogvideo.build import stage_source; stage_source()' && \
    /opt/cogvideo-venv/bin/pip install --no-deps /opt/cogvideo/packages/SwissArmyTransformer-0.2.9.tar.gz /opt/cogvideo/packages/icetk-0.0.4.tar.gz && \
    CC=gcc CXX=g++ /opt/cogvideo-venv/bin/pip install --no-build-isolation --no-deps /opt/cogvideo/local-attention && \
    /opt/cogvideo-venv/bin/python services/workers/video/cogvideo/preflight.py
ENV HOME=/tmp
USER 10001:10001
ENTRYPOINT ["python3", "-m", "services.workers.media_cli"]
