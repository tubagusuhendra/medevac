#!/usr/bin/env bash
# Dump the database to backups/medevac-YYYYmmdd-HHMMSS.sql.gz. Run from cron; test a restore regularly.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
out="backups/medevac-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose exec -T db pg_dump -U medevac -d medevac --no-owner | gzip > "$out"
chmod 600 "$out"
echo "$out ($(du -h "$out" | cut -f1))"
# Keep the last 14 dumps.
ls -1t backups/medevac-*.sql.gz | tail -n +15 | xargs -r rm --
