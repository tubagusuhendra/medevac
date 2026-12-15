# syntax=docker/dockerfile:1
FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
# Version pinned to the one used in development ; bump together with uv.lock.
COPY --from=ghcr.io/astral-sh/uv:0.12.3 /uv /usr/local/bin/uv
WORKDIR /app

# Dependencies first so code changes do not invalidate this layer.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY alembic.ini seed.py seed_cases.py create_admin.py ./
COPY app ./app
COPY migrations ./migrations

RUN useradd --system --uid 10001 --no-create-home medevac
USER medevac
ENV PATH="/app/.venv/bin:$PATH"
EXPOSE 8000
# Behind nginx: trust X-Forwarded-* only from the compose network.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
