# DALL-E Mini. Two interpreters in one image, which is the hosted design and not
# an accident: generation is JAX 0.4.30 with transformers 4.25.1, and the output
# review is the same historical Stable Diffusion checker that needs torch 1.11
# and transformers 4.19.2. They cannot share an environment, so the reviewer
# gets a pinned Python 3.10 of its own at /opt/mini-review.
#
# Unlike the other GPU workers this needs no CUDA wheel substitution: the
# jax-cuda12 plugin already targets sm_86. The reviewer's torch still needs the
# PT_GNU_STACK patch, because that is about loading the library at all on a
# kernel >= 6.14 rather than about which card it runs on.
#
# Weights are not baked. The code already reads /opt/models/dalle-mini, which
# the chart mounts from the archive.
FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends git libgomp1 \
 && rm -rf /var/lib/apt/lists/*
COPY services/workers/dalle_mini/code-lock.json /opt/code-lock.json
RUN pip install --no-cache-dir jax==0.4.30 jaxlib==0.4.30 \
      'jax-cuda12-plugin[with_cuda]==0.4.30' jax-cuda12-pjrt==0.4.30 flax==0.8.5 \
      transformers==4.25.1 numpy==1.26.4 Pillow==9.5.0 optax==0.2.5 \
      orbax-checkpoint==0.6.4 chex==0.1.90 huggingface-hub==0.36.2 tokenizers==0.13.3 \
      scipy==1.17.1 ml-dtypes==0.5.4 \
 && python - <<'PYEOF'
import json, subprocess, sys
lock = json.load(open('/opt/code-lock.json'))
subprocess.run([sys.executable, '-m', 'pip', 'install', '--no-cache-dir',
                f"dalle-mini @ {lock['wheel_url']}#sha256={lock['wheel_sha256']}",
                f"git+https://github.com/patil-suraj/vqgan-jax.git@{lock['vqgan_jax_commit']}"], check=True)
PYEOF
# The reviewer's own interpreter, pinned separately so the two dependency sets
# never meet. Same package set as review_image.py.
RUN pip install --no-cache-dir uv==0.8.0 \
 && UV_PYTHON_INSTALL_DIR=/opt/review-python timeout 300 uv python install 3.10.17 \
 && UV_PYTHON_INSTALL_DIR=/opt/review-python uv venv --python 3.10.17 /opt/mini-review \
 && timeout 600 uv pip install --python /opt/mini-review/bin/python \
      'torch==1.11.0' 'numpy==1.23.5' 'Pillow==9.5.0' 'transformers==4.19.2' \
      'tokenizers==0.12.1' 'huggingface-hub==0.25.2' 'diffusers==0.3.0' \
      'scipy==1.10.1' 'setuptools==69.5.1'
COPY services/k8s/worker/clear_execstack.py /opt/clear_execstack.py
RUN /opt/mini-review/bin/python /opt/clear_execstack.py /opt/mini-review/lib/python3.10/site-packages/torch
# The flat module layout the credential-free children import by PYTHONPATH,
# matching modal_image.py and review_image.py's add_local_file lists exactly.
COPY services/workers/dalle_mini /app/services/workers/dalle_mini
RUN mkdir -p /opt/mini-worker \
 && for name in constants.py errors.py compat.py stage_ref.py child_env.py runtime.py \
      native_worker.py integrity_review.py png_validate.py receipt_verify.py output_review.py run_to_volume.py \
      load_params_cpu.py code-lock.json serve_cli.py serving.py tokenizer.py \
      public_stage.py artifact-files.json word_stage.py safety.py safety-lock.json reviewer.py; do \
      cp /app/services/workers/dalle_mini/$name /opt/mini-worker/$name; done
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app:/opt/mini-worker \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    TOKENIZERS_PARALLELISM=false WANDB_MODE=disabled \
    OLD_MODELS_MINI_REVIEW_ROOT=/opt/models/sd14
# An unimportable worker must fail the build, not a request forty seconds in.
# Both interpreters, because a broken reviewer only shows up after a generation.
# Through compat.apply_all first, because dalle-mini 0.1.1 on these pins needs
# three import-only aliases and a bare `import dalle_mini` fails without them.
# Not import_dalle_mini, which also re-hashes the 34 MB word asset that arrives
# as a mount rather than a layer.
RUN python -c "import sys; sys.path.insert(0,'/opt/mini-worker'); \
import jax; from compat import apply_all; print('shims:', apply_all()); \
from dalle_mini import DalleBart, DalleBartProcessor; import vqgan_jax; \
print('generation imports verified, jax', jax.__version__)" \
 && /opt/mini-review/bin/python -c "import torch, diffusers, transformers; from diffusers.pipelines.stable_diffusion.safety_checker import StableDiffusionSafetyChecker; print('review imports verified, torch', torch.__version__)"
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
