# Explicit private preview image targets only. This file is not referenced by production workflows.
FROM node:22-bookworm-slim AS web-build
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY docs/contracts/openapi.yaml /src/docs/contracts/openapi.yaml
# Browser/API are served on the same origin. Refuse to bake a production endpoint into the bundle.
RUN VITE_AGENT_PREVIEW=true VITE_API_URL="" VITE_API_BASE_URL="" npm run build && npm run check:bundle

FROM python:3.12-slim-bookworm AS isolated-base
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=8000
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    useradd --system --uid 10001 --no-create-home preview

FROM isolated-base AS preview-worker
COPY worker/requirements.txt /opt/requirements/worker.txt
COPY infra/azure-preview/worker-requirements.txt /opt/requirements/preview-worker.txt
RUN pip install -r /opt/requirements/worker.txt -r /opt/requirements/preview-worker.txt
COPY worker/ worker/
COPY api/core/ api/core/
COPY api/__init__.py api/agent_jobs.py api/agent_alerts.py api/
USER preview
ENTRYPOINT ["python", "-m", "worker.agent_jobs", "--managed-identity-only"]

FROM isolated-base AS preview-api
# Preserve the source paths: engine/requirements.txt includes ../jobs/requirements-analyse.txt,
# which in turn includes jobs/requirements.txt.
COPY api/requirements.txt api/requirements.txt
COPY api/agent_documents/requirements.txt api/agent_documents/requirements.txt
COPY engine/requirements.txt engine/requirements.txt
COPY jobs/requirements-analyse.txt jobs/requirements.txt jobs/
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng && \
    rm -rf /var/lib/apt/lists/* && \
    pip install -r api/requirements.txt -r api/agent_documents/requirements.txt -r engine/requirements.txt
COPY api/ api/
COPY engine/ engine/
COPY jobs/ jobs/
COPY infra/migrations/ infra/migrations/
COPY infra/azure-preview/migrations.sha256 infra/azure-preview/migrations.sha256
COPY worker/ worker/
COPY --from=web-build /src/web/dist/ /app/preview-web/
USER preview
EXPOSE 8000
# No forwarded proxy trust, public ingress or request body logging is enabled here.
CMD ["sh", "-c", "exec uvicorn api.preview_app:create_preview_app --factory --host 0.0.0.0 --port \"$PORT\" --no-access-log --no-proxy-headers --timeout-graceful-shutdown 5"]
