# DCGAN and pix2pix. Only code and authored fixtures are built into the
# worker. The original adapters verify mounted weights before loading.
FROM python:3.10-slim
RUN pip install --no-cache-dir numpy==2.0.2 Pillow==11.3.0 torchfile==0.1.0 \
 && pip install --no-cache-dir torch==2.8.0+cpu --index-url https://download.pytorch.org/whl/cpu \
      --extra-index-url https://pypi.org/simple
COPY services/workers/dcgan/artifact-lock.json services/workers/dcgan/convert.py \
     services/workers/dcgan/model.py services/workers/dcgan/runtime.py /opt/dcgan/
COPY services/workers/pix2pix/sources /opt/pix2pix-sources
COPY services/workers/pix2pix/AUTHOR-LICENSE.txt /opt/pix2pix/AUTHOR-LICENSE.txt
COPY public/sources/pix2pix/palette.json /opt/pix2pix/palette.json
RUN ln -s /tmp/netG.pt /opt/dcgan/netG.pt \
 && ln -s /tmp/conversion.json /opt/dcgan/conversion.json \
 && ln -s /opt/models/pix2pix/facades_label2photo.pth /opt/pix2pix/facades_label2photo.pth \
 && ln -s /opt/models/pix2pix/networks.py /opt/pix2pix/networks.py \
 && ln -s /opt/models/pix2pix-edges /opt/pix2pix-edges
COPY services/workers/dcgan /app/services/workers/dcgan
COPY services/workers/pix2pix /app/services/workers/pix2pix
COPY services/k8s/worker /app/services/k8s/worker
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 PYTHONHASHSEED=0 OMP_NUM_THREADS=2 MKL_NUM_THREADS=2
USER 65534:65534
ENTRYPOINT ["python", "/app/services/k8s/worker/entry.py"]
