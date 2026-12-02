#!/usr/bin/env bash
# Synthetic data for staging/demo ONLY (CLAUDE.md rule 13). Needs SEED_USER_PASSWORD in .env.
set -euo pipefail
cd "$(dirname "$0")/.."
grep -q '^SEED_USER_PASSWORD=.\+' .env || { echo "Set SEED_USER_PASSWORD in .env first"; exit 1; }
docker compose run --rm -e SEED_USER_PASSWORD="$(grep '^SEED_USER_PASSWORD=' .env | cut -d= -f2-)" api python -m seed
