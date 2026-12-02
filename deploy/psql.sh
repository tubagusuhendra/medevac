#!/usr/bin/env bash
# Open a psql shell inside the db container (no port needed). Extra args go to psql:
#   bash deploy/psql.sh                          interactive
#   bash deploy/psql.sh -c "select count(*) from cases"
set -euo pipefail
cd "$(dirname "$0")/.."
exec docker compose exec db psql -U medevac -d medevac "$@"
