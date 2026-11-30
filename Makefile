BE := cd medevac-backend &&

.PHONY: up down test lint fmt

up:
	docker compose up -d --build

down:
	docker compose down

test:
	$(BE) uv run pytest

lint:
	$(BE) uv run ruff check . && uv run ruff format --check . && uv run mypy app tests

fmt:
	$(BE) uv run ruff format . && uv run ruff check --fix .
