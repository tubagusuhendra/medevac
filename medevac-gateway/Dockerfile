# syntax=docker/dockerfile:1
# Ingest Gateway (docs/INGEST_GATEWAY.md). Runs behind Nginx stream; publishes no port itself.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY --from=ghcr.io/astral-sh/uv:0.12.3 /uv /usr/local/bin/uv
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY gateway ./gateway

RUN useradd --system --uid 10001 --no-create-home gateway
USER gateway
ENV PATH="/app/.venv/bin:$PATH"
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["python", "-m", "gateway.healthcheck"]
CMD ["python", "-m", "gateway.listener"]
