# The artifact fetcher: runs the repository's own hash-pinned downloader,
#   ./oldmodels download|verify --docker <ids> --home <dir>
# It needs only the Python standard library plus the JSON pins under config/,
# services/, tools/archive and docs/archive, so there is nothing to install.
# .dockerignore keeps the context small and re-includes docs/archive.
FROM python:3.11-slim
WORKDIR /app
COPY . .
ENV PYTHONDONTWRITEBYTECODE=1
USER 65534:65534
ENTRYPOINT ["python3", "/app/oldmodels"]
