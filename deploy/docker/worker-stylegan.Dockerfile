# StyleGAN worker. Transcribed from services/workers/stylegan/image.py, with one
# deliberate substitution.
#
# Dan's base is tensorflow/tensorflow 1.15.5-gpu-py3, which carries CUDA 10.0.
# That toolchain cannot emit code for this GPU at all: ptxas reports
# "Value 'sm_86' is not defined for option 'gpu-name'". TensorFlow then carries
# on, every convolution returns garbage, and the uint8 output transform clips it
# into a uniformly white image whose receipt is flawless. Measured: max 6.35e12
# where correct output is about [-1, 1].
#
# NVIDIA's own TF1 container is the fix: the SAME TensorFlow 1.15.5, built
# against CUDA 11.8, so the version the verifier pins is preserved and the
# compiler understands this card. It is anonymously pullable.
#
# The 2018 source needs no CUDA toolchain of its own. The pinned tarball
# (1e0d5c78) contains no .cu files and no custom_ops.py; those arrived with
# StyleGAN 2. nvcc is present in this base anyway, but nothing uses it.
FROM nvcr.io/nvidia/tensorflow:22.12-tf1-py3

# The same three pins image.py:15 installs. Pillow and scipy are downgraded from
# what the base ships so the receipt matches what stylegan-output.mjs expects;
# the assertion below fails the build if that breaks TensorFlow.
RUN /usr/bin/python3 -m pip install --no-cache-dir \
      Pillow==8.4.0 requests==2.27.1 scipy==1.5.4
RUN /usr/bin/python3 -c "\
import sys, tensorflow, numpy, PIL, scipy;\
assert tensorflow.__version__ == '1.15.5', tensorflow.__version__;\
print('  ', sys.version.split()[0], 'tf', tensorflow.__version__, 'numpy', numpy.__version__, \
      'pillow', PIL.__version__, 'scipy', scipy.__version__)"

# Only the pinned author code is staged at build time. The runner rechecks
# the chosen domain checkpoint before deserialization.
COPY services/workers/stylegan/stage.py services/workers/stylegan/controls.py \
     services/workers/stylegan/domain_controls.py services/workers/stylegan/runner.py \
     /opt/stylegan-worker/
RUN cd /opt/stylegan-worker && /usr/bin/python3 -c "from stage import stage_sources, Path; stage_sources(Path('/opt/stylegan'))" \
 && for name in ffhq bedrooms cats cars; do ln -s "/opt/models/stylegan/$name.pkl" "/opt/stylegan/$name.pkl"; done
COPY public/sources/stylegan/domains.json /opt/stylegan/domains.json
# Prove the original code imports against this TensorFlow before going further.
RUN /usr/bin/python3 -c "\
import sys; sys.path.insert(0, '/opt/stylegan/code');\
import dnnlib.tflib, training.networks_stylegan;\
print('  original StyleGAN imports verified against this TensorFlow')"

COPY services/workers/stylegan /app/services/workers/stylegan
COPY services/k8s/worker /app/services/k8s/worker
RUN rm -rf /app/services/workers/stylegan/__pycache__
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0 \
    TF_CPP_MIN_LOG_LEVEL=2 PYTHONNOUSERSITE=1 \
    OLD_MODELS_BASE_IMAGE_DIGEST=sha256:d2f4b0dee36cc44456d9d95bf463d69a6cefb151a906a4cce4f4ca0dd2e25a1f
RUN mkdir -p /results && chown 65534:65534 /results
USER 65534:65534
ENTRYPOINT ["/usr/bin/python3", "/app/services/k8s/worker/entry.py"]
