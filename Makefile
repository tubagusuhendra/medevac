BE := cd medevac-backend &&

.PHONY: up migrate test lint fmt

# Needs local PostgreSQL running and medevac-backend/.env filled (copy from .env.example).
up:
	$(BE) uv run uvicorn app.main:app --reload --port 8000

migrate:
	$(BE) uv run alembic upgrade head

test:
	$(BE) uv run pytest

lint:
	$(BE) uv run ruff check . && uv run ruff format --check . && uv run mypy app tests migrations

fmt:
	$(BE) uv run ruff format . && uv run ruff check --fix .
