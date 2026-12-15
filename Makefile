BE := cd medevac-backend &&
FE := cd medevac-frontend &&
GW := cd medevac-gateway &&

.PHONY: up worker ingest migrate seed seed-cases test e2e lint fmt gen-client

# Needs local PostgreSQL running and medevac-backend/.env filled (copy from .env.example).
up:
	$(BE) uv run uvicorn app.main:app --reload --port 8000

worker:  ## vital recording job (VR-06); run next to `make up`
	$(BE) uv run python -m app.worker

ingest:  ## Ingest Gateway MLLP listener (docs/INGEST_GATEWAY.md); needs medevac-gateway/.env
	$(GW) uv run python -m gateway.listener

migrate:
	$(BE) uv run alembic upgrade head

seed:
	$(BE) uv run python -m seed

seed-cases:  ## synthetic web-flow cases (N=24 by default)
	$(BE) uv run python -m seed_cases $(N)

test:
	$(BE) uv run pytest
	$(GW) uv run pytest
	$(FE) npm run test

# Full flow in a browser. Resets + seeds TEST_DATABASE_URL, starts its own backend (:8001) and Vite (:5174).
# First run: cd medevac-frontend && npx playwright install chromium
e2e:
	$(FE) npm run e2e

lint:
	$(BE) uv run ruff check . && uv run ruff format --check . && uv run mypy app tests migrations seed.py seed_cases.py simulate_monitor.py create_admin.py
	$(GW) uv run ruff check . && uv run ruff format --check . && uv run mypy gateway tests
	$(FE) npm run lint

fmt:
	$(BE) uv run ruff format . && uv run ruff check --fix .
	$(GW) uv run ruff format . && uv run ruff check --fix .

# Dump OpenAPI from the app (needs medevac-backend/.env, no running server or DB) and regenerate the TS client types. Commit the result.
gen-client:
	$(BE) uv run python -c "import json; from app.main import app; print(json.dumps(app.openapi()))" > ../medevac-frontend/openapi.json
	# openapi-typescript needs TypeScript 5 (peer ^5) while the app uses TS 7: run it isolated via npx.
	$(FE) npx -y -p openapi-typescript@7.13.0 -p typescript@5 openapi-typescript openapi.json -o src/api/schema.d.ts
