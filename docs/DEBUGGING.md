# Debug dan trace log

Log = satu JSON per baris di stdout Docker (rotasi 10 MB x 5 per service). **Tidak ada payload, token, atau data pasien di log**; itu disengaja. Log hanya metadata plus ID untuk mengikuti satu kejadian.

## Tiga ID

| ID | Asal | Muncul di |
| --- | --- | --- |
| `request_id` | Header `X-Request-ID` (UUID). API membuatnya bila klien tidak kirim. Gateway membuat satu per pengiriman ke API | log `api`, `worker`, log `gateway` (event `DELIVERED`/`DELIVERY_RETRY`/`DELIVERY_REJECTED`), body error API (`request_id`), tabel `audit_events` + `outbox_events` |
| `source_event_id` | HL7 MSH-10 dari monitor | log `gateway`, tabel `ingest_events`, `gateway_rejections`, antrean gateway |
| `correlation_id` | 8 hex per koneksi/pesan di gateway | log `gateway` saja (`ACCEPTED`, `UNKNOWN_DEVICE`, ...) |

## Satu perintah

```
bash deploy/trace.sh <id> [since]      # since default 24h; contoh: 30m, 2h
```

Mencari ID di log api, worker, gateway dan di `audit_events`, `outbox_events`, `ingest_events`, `gateway_rejections`. Jalankan dari `/opt/medevac` di server. Tidak mencetak HL7 mentah.

## Skenario

**Error di UI / 500.** Ambil `request_id` dari body response atau header `X-Request-ID` (tab Network). `bash deploy/trace.sh <request_id>`. Stack trace ada di baris `unhandled error` log api.

**Aksi kasus: siapa mengubah apa.** Sama; `audit_events` memuat `action`, `actor_id`, `entity_id` untuk `request_id` itu.

**Data monitor tidak masuk.**
1. Admin → Integrasi perangkat → Tinjauan data perangkat: alasan penolakan (`UNKNOWN_DEVICE`, `DEVICE_IP_MISMATCH`, ...).
2. Filter log gateway per event:
   `docker compose -f deploy/ingest/docker-compose.yml logs --no-log-prefix gateway | jq -c 'select(.event=="UNKNOWN_SENDER_IP")'`
   Event: `ACCEPTED`, `UNKNOWN_SENDER_IP`, `UNKNOWN_DEVICE`, `DEVICE_IP_MISMATCH`, `INVALID_MESSAGE`, `RATE_LIMITED`, `FRAME_TOO_LARGE`, `CLOCK_SKEW`, `QUEUE_WRITE_FAILED`, `DELIVERED`, `DELIVERY_RETRY`, `DELIVERY_REJECTED`, `DELIVERY_LOOP_FAILED`, `REGISTRY_REFRESH_FAILED`.
3. Tidak ada baris sama sekali = pesan tidak sampai: cek firewall/port `INGEST_MLLP_PORT`, IP publik kapal, dan `capture_raw.py` (`medevac-gateway/scripts/`) di jaringan monitor.
4. `DELIVERY_RETRY` berulang: API mati atau token salah (401 = `ERROR`). Pesan aman di antrean, terkirim ulang bertahap.

**Antrean gateway.** Status per pesan (tanpa isi):
```
docker compose -f deploy/ingest/docker-compose.yml exec gateway python - <<'PY'
import sqlite3
for r in sqlite3.connect("/data/queue.sqlite3").execute("select status, count(*), max(received_at) from messages group by status"): print(r)
PY
```
`FAILED` / `UNKNOWN_DEVICE` punya kolom `error`; tambahkan `where source_event_id='...'` untuk satu pesan.

## Filter log yang sering dipakai

```
docker compose logs --no-log-prefix api | jq -c 'select(.level=="ERROR")'
docker compose logs --no-log-prefix api | jq -c 'select(.request_id=="<id>")'
docker compose logs --no-log-prefix --since 1h worker | jq -c 'select(.level!="INFO")'
```

## HL7 mentah (hanya bila terpaksa)

Isi pesan ada di antrean gateway (kolom `raw`) dan memuat data klinis. Hanya data sintetis di staging (CLAUDE.md aturan 13). Jangan salin ke tiket, chat, atau log. Query satu baris saja:
```
... exec gateway python -c "import sqlite3;print(sqlite3.connect('/data/queue.sqlite3').execute(\"select raw from messages where source_event_id=?\",('<MSH-10>',)).fetchone())"
```

## Log akses API

Tiap request menulis satu baris logger `app.access`: `GET /v1/cases 200 12ms` plus `request_id`. Hanya path, tanpa query string (bisa memuat identitas pasien). `/health` tidak dicatat. Contoh:
```
docker compose logs --no-log-prefix api | jq -c 'select(.logger=="app.access" and (.msg|test(" 5[0-9][0-9] ")))'
```

## Belum ada

- Log terpusat dan alert; sekarang hanya `docker compose logs`.
