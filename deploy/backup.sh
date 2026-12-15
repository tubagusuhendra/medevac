#!/usr/bin/env bash
# Backup DB + case attachments (P1.15, docs/GO_LIVE.md §4). Run from cron; test a restore regularly.
#   backups/medevac-<TS>.sql.gz   pg_dump, without the rows of monitor_waveforms (24 h screen buffer, not RME)
#   backups/minio-<TS>.tgz        MinIO data volume (attachments; objects are never rewritten)
# Optional in .env:
#   BACKUP_KEEP=14                 local sets kept
#   BACKUP_REMOTE=user@host:/dir   rsync target off this server (strongly advised; GO_LIVE.md B3)
# Exit code != 0 on any failure so cron/monitoring can alert.
set -euo pipefail
cd "$(dirname "$0")/.."
env_get() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true; }
keep=$(env_get BACKUP_KEEP); keep=${keep:-14}
remote=$(env_get BACKUP_REMOTE)

umask 077
mkdir -p backups
ts=$(date +%Y%m%d-%H%M%S)
db="backups/medevac-$ts.sql.gz"
files="backups/minio-$ts.tgz"

docker compose exec -T db pg_dump -U medevac -d medevac --no-owner \
  --exclude-table-data=monitor_waveforms | gzip > "$db.part"
gzip -t "$db.part" && mv "$db.part" "$db"

docker run --rm -v "medevac_miniodata:/data:ro" -v "$PWD/backups:/b" alpine \
  tar czf "/b/minio-$ts.tgz.part" -C /data .
mv "$files.part" "$files"
echo "$db ($(du -h "$db" | cut -f1)), $files ($(du -h "$files" | cut -f1))"

# Keep the newest $keep sets locally.
for pat in 'medevac-*.sql.gz' 'minio-*.tgz'; do
  find backups -maxdepth 1 -name "$pat" -printf '%T@ %p\n' | sort -rn | tail -n +$((keep + 1)) | cut -d' ' -f2- | xargs -r rm --
done

if [ -n "$remote" ]; then
  rsync -a "$db" "$files" "$remote/"
  echo "copied to $remote"
else
  echo "WARNING: BACKUP_REMOTE not set, backup only on this server" >&2
fi
