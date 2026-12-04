#!/usr/bin/env bash
# Synthetic data for STAGING/demo only (CLAUDE.md rule 13: never real data, never production).
# Usage: bash deploy/seed.sh [N]      N = number of synthetic cases (default 60, max 500)
# Needs SEED_USER_PASSWORD in .env: the password every synthetic user gets. Safe to re-run:
# users/master data and cases are skipped when they already exist.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "No .env: run bash deploy/setup.sh first"; exit 1; }
grep -q '^SEED_USER_PASSWORD=.\+' .env || { echo "Set SEED_USER_PASSWORD in .env first (staging only)"; exit 1; }
# Guard: refuse on anything that looks like production (HTTPS public URL + secure cookies).
if grep -q '^COOKIE_SECURE=true' .env && ! grep -q '^ALLOW_SEED=true' .env; then
  echo "COOKIE_SECURE=true: this looks like production. Seeding is for staging only."
  echo "If this really is staging behind HTTPS, add ALLOW_SEED=true to .env and re-run."
  exit 1
fi

pw="$(grep '^SEED_USER_PASSWORD=' .env | cut -d= -f2-)"
run() { docker compose run --rm -e SEED_USER_PASSWORD="$pw" api "$@"; }
run python -m seed
run python -m seed_cases "${1:-24}"
echo
echo "Done. Log in with any user below; the password is SEED_USER_PASSWORD from .env:"
echo "  admin, alarm1, alarm2, dokter.utama, dokter.cadangan, pjklinik, viewer, medic1..medic5"
