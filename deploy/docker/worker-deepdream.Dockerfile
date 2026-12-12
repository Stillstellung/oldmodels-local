# DeepDream worker. Transcribed from services/workers/deepdream/modal_worker.py.
#
# This is the one family whose container is genuinely archaeological: it runs
# Debian bullseye's 2018 Caffe package under the distribution's own Python 3.9,
# because services/providers/deepdream-output.mjs pins every one of those
# versions exactly (python 3.9.2, numpy 1.19.5, scipy 1.6.0, Pillow 8.1.2,
# caffe 1.0.0+git20180821.99bd997-8+b2, openblas 0.3.13+ds-3+deb11u1). Every one
# is still served by deb.debian.org, so this runs with no declared deviation
# beyond the ones the original receipt already carried.
#
# There is deliberately only one Python here. The Modal image added a separate
# 3.11 for the wrapper and ran Caffe under /usr/bin/python3; a single interpreter
# is simpler and the worker code is 3.9-compatible.
FROM debian:bullseye-slim
RUN printf 'deb http://deb.debian.org/debian bullseye main\n' > /etc/apt/sources.list \
 && rm -f /etc/apt/sources.list.d/* \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      python3-caffe=1.0.0+git20180821.99bd997-8+b2 \
      libopenblas0-pthread=0.3.13+ds-3+deb11u1 \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Refuse to build if the distribution ever moves off the pinned versions, since
# the verifier would reject every receipt and the reason would be obscure.
RUN /usr/bin/python3 -c "\
import caffe, numpy, scipy, PIL, platform, sys;\
caffe.set_mode_cpu();\
want = {'python': '3.9.2', 'numpy': '1.19.5', 'scipy': '1.6.0', 'Pillow': '8.1.2'};\
got = {'python': platform.python_version(), 'numpy': numpy.__version__, 'scipy': scipy.__version__, 'Pillow': PIL.__version__};\
sys.exit(0) if got == want else sys.exit(f'pinned versions unavailable: want {want}, got {got}')"
ENV OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2
COPY services/workers/deepdream/stage.py services/workers/deepdream/networks.py /build/deepdream/
RUN cd /build && /usr/bin/python3 -m deepdream.stage
COPY services/workers/deepdream /opt/deepdream
COPY public/sources/deepdream /opt/deepdream-sources
COPY services/workers/deepdream /app/services/workers/deepdream
COPY services/k8s/worker /app/services/k8s/worker
# reference/ is dropped from the runtime copy at /opt but kept under /app: the
# optional mounted self-test compares against reference/clouds-seed-42.png.
RUN rm -rf /opt/deepdream/reference /opt/deepdream/__pycache__ \
           /app/services/workers/deepdream/__pycache__
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0
RUN mkdir -p /results && chown 65534:65534 /results
USER 65534:65534
ENTRYPOINT ["/usr/bin/python3", "/app/services/k8s/worker/entry.py"]
