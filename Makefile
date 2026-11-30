BE := cd medevac-backend &&

.PHONY: up migrate seed test lint fmt

# Needs local PostgreSQL running and medevac-backend/.env filled (copy from .env.example).
up:
	$(BE) uv run uvicorn app.main:app --reload --port 8000

migrate:
	$(BE) uv run alembic upgrade head

seed:
	$(BE) uv run python -m seed

test:
	$(BE) uv run pytest

lint:
	$(BE) uv run ruff check . && uv run ruff format --check . && uv run mypy app tests migrations seed.py

fmt:
	$(BE) uv run ruff format . && uv run ruff check --fix .
