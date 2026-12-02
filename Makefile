BE := cd medevac-backend &&
FE := cd medevac-frontend &&

.PHONY: up migrate seed seed-cases test lint fmt gen-client

# Needs local PostgreSQL running and medevac-backend/.env filled (copy from .env.example).
up:
	$(BE) uv run uvicorn app.main:app --reload --port 8000

migrate:
	$(BE) uv run alembic upgrade head

seed:
	$(BE) uv run python -m seed

seed-cases:  ## synthetic cases for the queue (N=60 by default)
	$(BE) uv run python -m seed_cases $(N)

test:
	$(BE) uv run pytest
	$(FE) npm run test

lint:
	$(BE) uv run ruff check . && uv run ruff format --check . && uv run mypy app tests migrations seed.py seed_cases.py
	$(FE) npm run lint

fmt:
	$(BE) uv run ruff format . && uv run ruff check --fix .

# Dump OpenAPI from the app (needs medevac-backend/.env, no running server or DB) and regenerate the TS client types. Commit the result.
gen-client:
	$(BE) uv run python -c "import json; from app.main import app; print(json.dumps(app.openapi()))" > ../medevac-frontend/openapi.json
	# openapi-typescript needs TypeScript 5 (peer ^5) while the app uses TS 7: run it isolated via npx.
	$(FE) npx -y -p openapi-typescript@7.13.0 -p typescript@5 openapi-typescript openapi.json -o src/api/schema.d.ts
