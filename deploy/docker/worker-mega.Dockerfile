# Reuse the historical DalleBart runtime, with the Mega accession and lock.
FROM oldmodels/worker-mini:local
COPY services/workers/dalle_mega/model-profile.json /opt/mini-worker/model-profile.json
COPY config/dalle-mega-artifact-files.json /opt/mini-worker/artifact-files.json
ENV OLD_MODELS_RUNTIME_ID=dalle-mega-jax0430-l4-fp32-v1
