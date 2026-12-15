# How-to: melihat antrean gateway (SQLite) dan merapikan stack ingest

Gateway Contec menyimpan setiap pesan HL7 di file SQLite **sebelum** membalas ACK ke monitor, lalu
meneruskannya ke API. File ini juga arsip HL7 mentah (dihapus setelah `INGEST_ARCHIVE_HOURS`, default
48 jam). Dokumen ini: cara membacanya dengan aman, cara mendiagnosis waveform yang tertunda, dan cara
mematikan stack gateway lama.

> Isi kolom `raw` adalah **data klinis** (nilai vital, gelombang). Jangan disalin ke chat, tiket, atau
> log. Untuk diagnosis cukup metadata (`recent`, `failed`, `plan`); `raw` hanya untuk satu pesan
> tertentu saat benar-benar perlu.

## 1. Di mana filenya

| Hal | Nilai |
| --- | --- |
| Container | `medsa-ingest-gateway-1` (service `gateway`, project `medsa-ingest`) |
| Path di container | `/data/queue.sqlite3` (+ `-wal`, `-shm`) |
| Volume Docker | `medsa-ingest_gatewaydata` |
| Path di host | `/var/lib/docker/volumes/medsa-ingest_gatewaydata/_data/` (butuh root) |
| Tabel | `messages` (satu baris per pesan) |

Kolom `messages`: `id`, `received_at` (UTC, waktu gateway menerima), `sender_ip`, `vessel_code`,
`device_external_id` (MSH-4), `source_event_id` (MSH-10), `raw` (HL7 mentah), `sha256`, `status`,
`attempts`, `next_at` (epoch detik percobaan kirim berikutnya), `error`.

| `status` | Arti |
| --- | --- |
| `PENDING` | Belum terkirim ke API (normal: 0-10). Naik terus = API mati atau token salah |
| `DELIVERED` | Sudah di API; baris tinggal sebagai arsip mentah sampai `INGEST_ARCHIVE_HOURS` |
| `FAILED` | API menolak isinya (422); tidak dikirim ulang. Lihat kolom `error` |
| `UNKNOWN_DEVICE` | Contoh pesan dari monitor tak terdaftar (satu per menit), untuk Log kiriman monitor |

## 2. Cara lihat (tanpa instal apa pun)

Container tidak punya CLI `sqlite3`; pakai alat bawaan gateway yang membuka file **read-only**
(tidak bisa mengubah antrean walau salah ketik). Dari `/opt/medevac`:

```bash
IC="docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env"

$IC exec gateway python -m gateway.inspect_queue            # ringkasan
$IC exec gateway python -m gateway.inspect_queue recent 30  # 30 pesan terakhir (metadata)
$IC exec gateway python -m gateway.inspect_queue failed     # FAILED / UNKNOWN_DEVICE + error
$IC exec gateway python -m gateway.inspect_queue plan       # waktu + rencana query penting
$IC exec gateway python -m gateway.inspect_queue raw 12345  # HL7 mentah satu pesan (data klinis)
```

Contoh `summary`:

```
file: /data/queue.sqlite3  1027 MB (with WAL)
pages: 248984, free (reused, not returned to disk): 46484
status          rows
DELIVERED       123647
FAILED          8619
PENDING         4
UNKNOWN_DEVICE  5842
oldest PENDING: 2026-12-15T03:40:12.100+00:00
received since 2026-12-15T02:00 UTC: 3540
```

Yang perlu dilihat:
- **`PENDING` kecil dan `oldest PENDING` beberapa detik lalu** = sehat.
- **`PENDING` naik / `oldest PENDING` menit-menit lalu** = pengiriman macet: `$IC logs --tail 50 gateway`
  (cari `DELIVERY_RETRY`, `DELIVERY_REJECTED`, `REGISTRY_REFRESH_FAILED`).
- **`received since ...`** kira-kira 3.600 per jam per monitor yang menyala (1 pesan/detik).

Contoh `plan` (harus `SEARCH ... USING ... INDEX`, **bukan** `SCAN messages`):

```
due (deliver loop): 2.3 ms  plan: SEARCH messages USING COVERING INDEX ix_messages_due (next_at<?)
prune (retention): 0.4 ms  plan: SEARCH messages USING INDEX ix_messages_received (received_at<?)
```

### Query SQL sendiri (read-only)

```bash
$IC exec gateway python - <<'PY'
import sqlite3
db = sqlite3.connect("file:/data/queue.sqlite3?mode=ro", uri=True)
q = """SELECT substr(received_at, 1, 16) AS menit, count(*) FROM messages
       WHERE received_at > datetime('now', '-15 minutes') GROUP BY 1 ORDER BY 1"""
for row in db.execute(q):
    print(*row)
PY
```

`mode=ro` wajib: gateway sedang menulis ke file yang sama. Jangan `DELETE`, `UPDATE`, atau `VACUUM`
dari luar gateway (lock lama = monitor tidak mendapat ACK).

### Salin file untuk dianalisis di laptop

Hanya bila perlu, karena file berisi data klinis. Pakai backup online SQLite (aman walau gateway
jalan), lalu hapus salinannya setelah selesai:

```bash
$IC exec gateway python -c "import sqlite3; s=sqlite3.connect('file:/data/queue.sqlite3?mode=ro', uri=True); d=sqlite3.connect('/data/copy.sqlite3'); s.backup(d); d.close()"
docker cp medsa-ingest-gateway-1:/data/copy.sqlite3 /tmp/queue-copy.sqlite3
$IC exec gateway rm /data/copy.sqlite3
# ... analisis ... lalu: rm /tmp/queue-copy.sqlite3
```

## 3. Diagnosis: waveform "TERTUNDA" di Alarm Center

Urutan cek, dari yang paling murah:

1. **Monitor mengirim tiap detik?** Jeda antar pesan yang diterima gateway:
   ```bash
   bash deploy/psql.sh -c "select to_char(received_at,'HH24:MI:SS.MS') tiba,
     round(extract(epoch from received_at - lag(received_at) over (order by received_at))::numeric,2) jeda
     from ingest_events where device_id = (select id from devices where external_id = 'CONTEC1')
     and received_at > now() - interval '40 seconds' order by received_at;"
   ```
   Sehat: `jeda` ~1,0. Bergelombang (5-7 pesan lalu diam 5-17 detik) = monitor menunggu ACK: lanjut 2.
2. **Query antrean memakai indeks?** `$IC exec gateway python -m gateway.inspect_queue plan`.
   `SCAN messages` atau ratusan ms = itu penyebabnya (lihat insiden di bawah).
3. **Disk sibuk?** `vmstat 1 5` kolom `wa` (I/O wait) tinggi terus = cari proses yang membaca disk.
4. **API lambat?** `docker compose logs --since 1m api | grep "POST /v1/ingest/monitor"`; normal < 300 ms.

### Insiden 15 Des 2026 (server dev): ACK tertahan oleh query antrean

- Gejala: waveform tertunda 15-36 detik; gateway menerima pesan bergelombang tiap 10-17 detik.
- Penyebab: query pengambil antrean (`Store.due()`) memakai `ORDER BY id`; tanpa statistik `ANALYZE`
  SQLite memilih **scan seluruh arsip** (140 ribu baris, 1 GB) alih-alih indeks parsial
  `ix_messages_due`. Satu panggilan 12,3 detik dengan lock antrean dipegang, sehingga ACK ke monitor
  menunggu dan monitor menahan pesannya. Makin besar arsip, makin parah.
- Perbaikan (`01d5410`, branch `fix/waveform-live`): `ORDER BY next_at, id` (tetap di indeks):
  2,3 ms pada file yang sama. Test `tests/test_store.py` mengunci rencana query-nya.
- Hasil: monitor kembali 1 pesan/detik; jeda di layar median 1,8 detik (p90 3,1).

## 4. Mematikan stack ingest lama (`ingest` + `nginx`, port 6661)

Desain 10 Des (TLS lewat Nginx, service `ingest`) sudah diganti gateway Contec 11 Des. Di server dev
container lamanya masih jalan karena dulu dibuat dari file compose yang sama, sedangkan file compose
sekarang hanya punya service `gateway`, jadi `up` tidak menyentuhnya.

Cek dulu (dari `/opt/medevac`):

```bash
docker ps --filter label=com.docker.compose.project=medsa-ingest --format '{{.Names}}\t{{.Ports}}\t{{.Status}}'
ss -tn state established '( sport = :6661 )'           # kosong = tidak ada yang terhubung
docker logs --since 1h medsa-ingest-nginx-1 2>&1 | tail -3
```

Di server dev 15 Des: tidak ada koneksi ke 6661; trafik terakhir dari `81.19.219.219` (bukan IP kapal,
kemungkinan pemindai internet). Monitor `CONTEC1` memakai port gateway baru (`INGEST_MLLP_PORT`).

Matikan:

```bash
$IC up -d --remove-orphans          # hapus service yang tidak ada lagi di compose (ingest, nginx)
docker ps --filter label=com.docker.compose.project=medsa-ingest --format '{{.Names}}'   # tinggal gateway
ss -tln | grep 6661 || echo "port 6661 tertutup"
```

`--remove-orphans` hanya menghapus container `ingest` dan `nginx`; container `gateway` dan volume
antrean (`medsa-ingest_gatewaydata`) tidak disentuh. Bila `$IC up` ingin dihindari, sama hasilnya:

```bash
docker rm -f medsa-ingest-ingest-1 medsa-ingest-nginx-1
```

Opsional, setelah yakin tidak dipakai lagi: sertifikat dan template lama
`deploy/ingest/certs/`, `deploy/ingest/nginx.conf.template` (bukan bagian repo yang aktif; jangan
dihapus bila `deploy/ingest/certs` masih dipakai untuk hal lain).

**Firewall:** `ufw` di server dev **tidak aktif** dan Docker melewati `ufw`. Port MLLP gateway hanya
boleh diakses dari IP kapal (spec GATEWAY_CONTEC A2). Atur di firewall provider (security group /
panel VPS), bukan di `ufw`.
