#!/usr/bin/env bash
# Follow one ID through the api, worker and gateway logs and the DB. ID = request_id (UUID, from an
# error response or the X-Request-ID header), source_event_id (HL7 MSH-10) or gateway correlation_id.
#   bash deploy/trace.sh <id> [since]      since default 24h (docker syntax: 30m, 2h, 2026-12-13)
# Prints metadata only. The raw HL7 is clinical data and is never printed here.
set -euo pipefail
cd "$(dirname "$0")/.."
id="${1:?usage: trace.sh <id> [since]}"; since="${2:-24h}"
[[ "$id" =~ ^[A-Za-z0-9._:-]{3,80}$ ]] || { echo "ID tidak valid" >&2; exit 2; }  # id goes into SQL below
app() { docker compose logs --no-log-prefix --since "$since" "$1" 2>&1 | grep -F -- "$id" || true; }
gw()  { docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env \
          logs --no-log-prefix --since "$since" gateway 2>&1 | grep -F -- "$id" || true; }
sql() { bash deploy/psql.sh -c "$1" 2>&1 | head -30; }
echo "== api";     app api
echo "== worker";  app worker
echo "== gateway"; gw
echo "== db: audit_events (request_id)"
sql "select occurred_at, action, entity_type, entity_id, actor_id from audit_events where request_id = '$id' order by occurred_at"
echo "== db: outbox_events (request_id)"
sql "select event_type, aggregate_type, aggregate_id from outbox_events where request_id = '$id'"
echo "== db: ingest_events / gateway_rejections (source_event_id)"
sql "select 'accepted' k, received_at, sender_ip::text, clock_skew_seconds::text note from ingest_events where source_event_id = '$id'
     union all select 'rejected', received_at, sender_ip::text, reason from gateway_rejections where source_event_id = '$id'"
