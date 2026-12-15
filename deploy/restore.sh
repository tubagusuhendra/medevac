#!/usr/bin/env bash
# Restore one backup set made by deploy/backup.sh (docs/GO_LIVE.md §4.4). DESTROYS the current database
# and attachments. Test it on another machine first.
#   bash deploy/restore.sh 20261215-020000
set -euo pipefail
cd "$(dirname "$0")/.."
ts=${1:?usage: deploy/restore.sh <TS> (from backups/medevac-<TS>.sql.gz)}
db="backups/medevac-$ts.sql.gz"
files="backups/minio-$ts.tgz"
[ -f "$db" ] && [ -f "$files" ] || { echo "missing $db or $files" >&2; exit 1; }
gzip -t "$db" && tar tzf "$files" > /dev/null

read -r -p "Replace database and attachments with backup $ts? Type the timestamp to confirm: " ok
[ "$ok" = "$ts" ] || { echo "aborted"; exit 1; }

docker compose stop api worker web
docker compose up -d db minio
docker compose exec -T db psql -U medevac -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS medevac WITH (FORCE)" -c "CREATE DATABASE medevac OWNER medevac"
gunzip -c "$db" | docker compose exec -T db psql -U medevac -d medevac -v ON_ERROR_STOP=1 -q
docker compose stop minio
docker run --rm -v "medevac_miniodata:/data" -v "$PWD/backups:/b:ro" alpine \
  sh -c "find /data -mindepth 1 -delete && tar xzf /b/minio-$ts.tgz -C /data"
docker compose up -d
docker compose exec -T db psql -U medevac -d medevac -Atc "select 'cases', count(*) from cases"
echo "restored $ts; check login, case count and one old attachment"
