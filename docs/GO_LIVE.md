# Go-live produksi — MEDSA Kapal Pertamina

Disusun 15 Des 2026. Asumsi beban: **±200 user terdaftar**, puncak ±40–60 sesi aktif bersamaan, 5 kapal × 1 monitor Contec.
Dokumen ini melengkapi, tidak menggantikan: [`deploy/README.md`](../deploy/README.md) (stack Docker),
[`deploy/HTTPS.md`](../deploy/HTTPS.md) (Caddy), [`deploy/ingest/README.md`](../deploy/ingest/README.md) (gateway Contec).

Angka "terukur" berasal dari staging `103.54.170.156` (2 vCPU, 3,8 GB RAM, 1 monitor, 15 Des). Angka lain = estimasi, ditandai.

---

## 0. Go / no-go

Go-live hanya bila semua **Wajib** selesai. Kolom "Status" diisi saat checklist dijalankan.

| # | Item | Jenis | Siapa | Status |
| --- | --- | --- | --- | --- |
| B1 | PR #25, #26, #27 di-merge, lalu #22, #23 → `main`; tag rilis `v1.0.0` | Wajib | Tim dev | |
| B2 | **Retensi data monitor (MON-22)**: angka hari dari PJ Klinik + Pertamina, lalu job retensi. Tanpa ini disk penuh (§5.3) | Wajib | PJ Klinik, Pertamina, dev | selesai di kode (migrasi 023, `MONITOR_RETENTION_DAYS` default 30 hari, usulan sementara); angka final dikonfirmasi PJ Klinik + Pertamina |
| B3 | **Backup lengkap (P1.15)**: DB + file lampiran MinIO + salinan di luar server + uji restore (§4) | Wajib | Dev + TI | skrip selesai; TI: isi `BACKUP_REMOTE`, cron, uji restore di server lain |
| B4 | Skrip pembuatan **Admin pertama produksi** (`create_admin.py`) | Wajib | Dev | selesai |
| B5 | Pooling DB dan worker uvicorn dapat diatur dari `.env` (§3) | Wajib | Dev | selesai di kode |
| B6 | TTL token dari `.env`, bukan angka tetap di `docker-compose.yml` (§6.2) | Wajib | Dev | selesai di kode |
| B7 | Hardening keamanan §6 (HSTS, user MinIO aplikasi, SSH key, log parameter DB) | Wajib | Dev + TI | |
| B8 | Persetujuan keamanan Pertamina untuk HL7/MLLP tanpa enkripsi + IP publik statis 5 kapal (GATEWAY_CONTEC pertanyaan terbuka) | Wajib | Pertamina | |
| B9 | Keputusan RPO/RTO (berapa lama data boleh hilang / sistem boleh mati) | Wajib | Pertamina | |
| B10 | Uji beban singkat di server produksi sebelum dibuka (§5.4) | Wajib | Dev | |
| N1 | UAT dengan bukti per ID: VR-15 perekaman vital, GW/AS gateway (sudah di staging) | Wajib | Tim operasi | |
| N2 | Pemantauan minimum (§7) | Wajib | TI | |
| S1 | Waveform tetap berlabel BELUM TERKALIBRASI sampai MON-09 (vendor) | Diketahui | — | sudah |
| S2 | P1.03 addendum, P1.06 IP/Device audit, P1.11 sesi aktif | Boleh menyusul | Dev | |

---

## 1. Spesifikasi server produksi

| | Minimum | Disarankan | Alasan |
| --- | --- | --- | --- |
| CPU | 4 vCPU | 4 vCPU | 2 proses API + worker + PostgreSQL + MinIO + gateway. Staging 2 vCPU terpakai <10% dengan 1 monitor |
| RAM | 8 GB | 8 GB | `shared_buffers` 1 GB + cache OS. Staging terpakai 1,3 GB |
| Disk | 200 GB SSD | 200 GB SSD + disk/remote terpisah untuk backup | Data monitor ±1,5 GB/hari tanpa retensi (§5.3); lampiran video s.d. 200 MB/file |
| OS | Ubuntu 22.04/24.04 LTS | idem | Prosedur `deploy/` diuji di Ubuntu |
| Jaringan | IP publik statis, DNS domain resmi | idem | HTTPS (Geolocation wajib HTTPS), firewall MLLP per IP kapal |

Satu server cukup untuk 200 user. Pisah DB ke server sendiri bila nanti CPU DB > 60% berkelanjutan.

---

## 2. Deploy (urutan)

Tulis hasil tiap langkah di log go-live. Perintah lengkap ada di dokumen `deploy/` yang dirujuk.

### 2.1 H-7: persiapan

1. B1 selesai: `main` berisi semua fitur, CI hijau, tag `v1.0.0`.
2. Server produksi siap (§1). Akses SSH **hanya key** (§6.1), user deploy non-root anggota grup `docker`.
3. DNS `medevac.<domain>` (+ `minio.<domain>` bila console dibuka) mengarah ke server.
4. Firewall provider: masuk hanya 22 (IP admin), 80, 443, dan port MLLP hanya dari IP 5 kapal.
5. Siapkan tujuan backup di luar server (§4.3) dan uji tulis.

### 2.2 H-1: pasang stack

```bash
git clone https://github.com/tubagusuhendra/medevac.git /opt/medevac && cd /opt/medevac
git checkout v1.0.0
bash deploy/setup.sh            # .env (password acak), kunci JWT, key gateway & password impor dicetak SEKALI
```

Simpan key gateway dan password impor di password manager tim, bukan di file/chat.
Isi `.env` (lihat `deploy/.env.example`), nilai produksi:

| Variabel | Produksi |
| --- | --- |
| `PUBLIC_URL` | `https://medevac.<domain>` |
| `COOKIE_SECURE` | `true` |
| `HTTP_PORT` | `127.0.0.1:8080` (hanya Caddy) |
| `MINIO_CONSOLE_BIND` | `127.0.0.1` |
| `SEED_USER_PASSWORD` | **kosong**; `ALLOW_SEED` tidak ada |
| `LOG_LEVEL` | `INFO` |
| `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `API_WORKERS` | §3 (setelah B5) |
| `ACCESS_TOKEN_TTL_MIN`, `REFRESH_TOKEN_TTL_DAYS`, `REFRESH_IDLE_HOURS` | 15 / 7 / 12 (setelah B6) |
| `MONITOR_RETENTION_DAYS` | 30 (default) atau angka final B2 |

```bash
docker compose up -d --build && docker compose ps     # semua Up/healthy, migrate exited 0
```

Caddy + HTTPS: `deploy/HTTPS.md` langkah 1–7, ditambah HSTS (§6.3).

### 2.3 H-1: data awal

1. Admin pertama: `docker compose run --rm -it api python create_admin.py <username> "<Nama>"`. Password diketik dua kali
   (min. 12, tidak muncul di layar/log), wajib diganti saat login pertama. Menolak bila sudah ada Admin aktif.
2. Login Admin → master data lewat **Import `.xlsx`** per menu (P1.14): Kode operasional, Kapal, RS rujukan,
   Operator aset, Aset evakuasi, Perangkat, Pengguna, Jadwal dokter, Integrasi perangkat (kapal + monitor + kode).
   Urutan: menu tanpa ketergantungan dulu (Kode operasional, Kapal), Pengguna setelah Kapal (cakupan kapal).
3. Pengguna hasil impor login dengan `IMPORT_DEFAULT_PASSWORD` dan wajib ganti password.
4. Pemetaan kode Contec: 1 HR, 17 SPO2, 20 RR, 21/22/23 suhu (`°C`), 24/26 BP. **Jangan** petakan 2 (PVC), 18 (PR), 25, 56–59 (lihat `NEXT_TICKETS.md` MON-11/12).

### 2.4 H-1: gateway Contec

`deploy/ingest/README.md` §4–7: `deploy/ingest/.env` (`INGEST_API_KEY` = key dari setup), `INGEST_IGNORE_DEVICE_OFFSET=true`,
firewall MLLP per IP kapal, `docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env up -d --build`.

### 2.5 Hari H: smoke test (bukti per baris)

| Cek | Cara | Harus |
| --- | --- | --- |
| Health | `curl -s https://medevac.<domain>/health` | `{"status":"ok"}` |
| HTTP → HTTPS | `curl -sI http://medevac.<domain>` | 308 ke https |
| Header | `curl -sI https://medevac.<domain>/` | `strict-transport-security`, `x-frame-options: DENY`, `x-content-type-options: nosniff` |
| Port tertutup | dari luar: `:8080`, `:9000`, `:9001`, `:5432` | timeout/refused |
| Login per role | Site Medic, Alarm Center, Dokter, PJ Klinik, Viewer, Admin | masuk ke halaman role |
| Alur kasus | Site Medic buat + kirim → AC claim → eskalasi → dokter | status berpindah, audit tercatat |
| Lampiran | unggah foto, buka dari AC | tampil |
| Monitor | 1 monitor kapal kirim | Live Monitor tampil, tanpa DATA LAMA pada HR/SpO2 |
| Export | Reports → Excel (AC dan Viewer) | file Viewer tanpa kolom identitas |
| Backup | jalankan §4 sekali | file ada di server **dan** di tujuan luar |

### 2.6 Rollback

Migrasi DB tidak diturunkan di produksi (`alembic downgrade` bisa menghapus kolom). Rollback = kembali ke tag sebelumnya **dan** restore dump yang dibuat tepat sebelum update:

```bash
bash deploy/backup.sh                         # SELALU sebelum update
git checkout <tag-lama> && docker compose up -d --build
# bila skema baru tidak cocok dengan kode lama: restore dump ke DB kosong (§4.4)
```

### 2.7 Update rutin setelah go-live

`bash deploy/backup.sh && git fetch && git checkout <tag-baru> && docker compose up -d --build`, di luar jam sibuk,
umumkan ke Alarm Center. `migrate` jalan otomatis sebelum `api`.

---

## 3. Connection pooling database

### 3.1 Kondisi sekarang (dicek di kode)

- `app/core/db.py`: `create_engine(..., pool_pre_ping=True)` → pool default SQLAlchemy **5 + overflow 10 = 15 koneksi per proses**, tunggu maks 30 s.
- API: **1 proses** uvicorn (`Dockerfile`, tanpa `--workers`). Endpoint sync berjalan di threadpool (40 thread), jadi di puncak 40 request bisa berebut 15 koneksi.
- SSE vital (`services/vitals_stream.py`): **1 koneksi PostgreSQL di luar pool per layar** yang membuka stream (LISTEN).
- Worker: 1 proses, pool sama (praktis 1–2 koneksi).
- PostgreSQL: `max_connections=100`, `shared_buffers=128MB` (default image). Staging: 8 koneksi terpakai.

### 3.2 Setelan untuk 200 user

| Komponen | Setelan | Koneksi maks |
| --- | --- | --- |
| API | `API_WORKERS=2`, per proses `DB_POOL_SIZE=10`, `DB_MAX_OVERFLOW=10`, `pool_timeout=10` s, `pool_recycle=1800` s | 2 × 20 = 40 |
| Worker | default (5 + 10) | 15 (pakai ±2) |
| SSE | 1 per layar vital terbuka (dokter/AC/Site Medic); estimasi puncak 20 | 20 |
| migrate, admin `psql`, backup | | 5 |
| **Total** | | **±80 < 100** |

PgBouncer **tidak** diperlukan di skala ini; dan LISTEN (SSE) butuh mode session, jadi PgBouncer mode transaction tidak bisa dipakai untuk stream.
Naikkan ke PgBouncer (session untuk SSE, transaction untuk API) bila `numbackends` mendekati 80 secara rutin.

Sudah di kode (B5): `DB_POOL_SIZE`, `DB_MAX_OVERFLOW` (default 10/10) di `config.py` → `create_engine(pool_size, max_overflow,
pool_timeout=10, pool_recycle=1800)`; `API_WORKERS` (default 2) → `WEB_CONCURRENCY` yang dibaca uvicorn sebagai `--workers`
(service `worker` tidak memakainya). Aman multi-proses: state di proses hanya cache kunci JWT dan klien MinIO (`@cache`);
pembatas login di DB.

### 3.3 Setelan PostgreSQL (server 8 GB)

Tambahkan ke service `db` di `docker-compose.yml`:

```yaml
    command: >
      postgres
      -c max_connections=100
      -c shared_buffers=1GB
      -c effective_cache_size=4GB
      -c work_mem=8MB
      -c maintenance_work_mem=256MB
      -c random_page_cost=1.1
      -c idle_in_transaction_session_timeout=60s
      -c log_min_duration_statement=500ms
      -c log_parameter_max_length=0
      -c log_parameter_max_length_on_error=0
```

- `log_parameter_max_length=0`: query lambat dicatat **tanpa nilai parameter** (bisa berisi nama pasien, aturan 5).
- `idle_in_transaction_session_timeout`: transaksi menggantung (bug/klien putus) tidak menahan lock selamanya. Tidak memengaruhi LISTEN (autocommit).
- `statement_timeout` sengaja **tidak** di level server (migrasi dan job retensi bisa lama); bila perlu, pasang hanya untuk API lewat `options=-c statement_timeout=30s` di URL koneksi API.
- Server dengan RAM lain: `shared_buffers` ±25% RAM untuk DB, `effective_cache_size` ±50%.

Cek setelah jalan: `docker compose exec db psql -U medevac -d medevac -c "select numbackends from pg_stat_database where datname='medevac'"`.

---

## 4. Backup dan restore

### 4.1 Yang harus dibackup

| Data | Di mana | Sekarang | Wajib |
| --- | --- | --- | --- |
| Database (kasus, RME, audit, master) | volume `pgdata` | `deploy/backup.sh` (`pg_dump`, 14 file, **di disk yang sama**) | ya + salinan luar server |
| File lampiran | volume `miniodata` | **tidak dibackup** (P1.15) | ya |
| `.env` + `deploy/secrets/jwt_private.pem` + `deploy/ingest/.env` | repo di server | tidak | ya, **terenkripsi**, terpisah dari data |
| Antrean gateway `queue.sqlite3` | volume `gatewaydata` | tidak | tidak: data sudah terkirim ke DB; `PENDING` hilang paling lama beberapa menit |
| `monitor_waveforms` | DB | ikut dump | tidak perlu isinya: buffer layar 24 jam, bukan RME |

### 4.2 Jadwal (usulan sampai B9 diputuskan)

| Apa | Kapan | Simpan |
| --- | --- | --- |
| Dump DB | tiap 6 jam (RPO ≤ 6 jam) | 14 hari lokal, 90 hari di luar server |
| Arsip lampiran | harian | 90 hari di luar server |
| `.env` + kunci | saat berubah | brankas tim (password manager / vault) |
| Uji restore | bulanan + sebelum go-live | catat durasi = RTO nyata |

Bila RPO harus menit (bukan jam): ganti dump dengan backup fisik + WAL archiving (pgBackRest/WAL-G). Butuh keputusan B9.

### 4.3 Skrip (`deploy/backup.sh`, P1.15)

Satu set per jalan: `backups/medevac-<TS>.sql.gz` (`pg_dump` tanpa isi `monitor_waveforms`, struktur tetap) dan
`backups/minio-<TS>.tgz` (volume `medevac_miniodata`; objek lampiran tidak pernah ditimpa, jadi salin selagi jalan
cukup konsisten). File ditulis `.part` dulu lalu diganti nama, izin 600. `.env`:

| Variabel | Isi |
| --- | --- |
| `BACKUP_KEEP` | jumlah set disimpan lokal (default 14 = 3,5 hari bila tiap 6 jam) |
| `BACKUP_REMOTE` | tujuan `rsync` di luar server, mis. `backup@10.0.0.5:/srv/medevac` (SSH key user deploy). Kosong = peringatan |

Cron: `0 */6 * * * cd /opt/medevac && bash deploy/backup.sh >> backups/cron.log 2>&1`. Skrip keluar non-0 bila gagal;
pemantauan (§7) memeriksa file terbaru di tujuan luar, bukan hanya log. Retensi 90 hari diatur di server tujuan.

### 4.4 Restore (`deploy/restore.sh`)

```bash
bash deploy/restore.sh 20261215-020000      # minta ketik ulang timestamp; MENGGANTI DB dan lampiran
```

Urutan skrip: cek kedua file utuh → stop `api`/`worker`/`web` → drop + create DB → load dump → kosongkan dan isi
volume MinIO → `docker compose up -d` → cetak jumlah kasus. Diuji lokal 15 Des (DB + lampiran kembali, isi waveform
tidak ikut). Lolos uji di server lain bila: login jalan, jumlah kasus sama, satu lampiran lama bisa dibuka,
`docker compose run --rm api alembic current` = head.

---

## 5. Performance

### 5.1 Sudah ada

- Index jalur baca terukur: antrean kasus `005` (138 → 0,45 ms pada 50 ribu kasus), Live Monitor `020` (268 → 22 ms), Log kiriman monitor `020` (2,8 s → 0,5 ms).
- Paging cursor di My cases, Reports, Log kiriman monitor; export laporan maks 50.000 baris.
- Gateway mengirim batch, API mencari penempatan sekali per detik; antrean gateway memakai index pending (MON-08).
- nginx: aset ber-hash di-cache 1 tahun, `index.html` tidak di-cache; Caddy `encode zstd gzip`.
- Pemakaian staging (1 monitor): API 100 MB / 8% CPU, DB 173 MB / 3%, gateway 34 MB.

### 5.2 Batas yang diketahui

| Batas | Dampak di 200 user | Kapan bertindak |
| --- | --- | --- |
| 1 proses API | antre di pool saat puncak | B5 (2 proses) sebelum go-live |
| SSE 1 koneksi DB per layar | ±20 koneksi, aman | > 50 layar vital terbuka: satu LISTEN bersama per proses |
| Antrean Alarm Center difilter di browser | lambat bila > 50 kasus aktif sekaligus | pindahkan filter ke server (STATUS "Hutang") |
| Riwayat vital tanpa paging (maks 5000 titik) | aman untuk perekaman ≤ 4 jam | perekaman lebih lama |

### 5.3 Pertumbuhan data (estimasi dari staging, monitor menyala terus)

| Tabel | Per monitor per hari | 5 monitor, 30 hari | Retensi sekarang |
| --- | --- | --- | --- |
| `monitor_readings` | ±520 ribu baris, ±210 MB | ±31 GB | `MONITOR_RETENTION_DAYS` (MON-22) |
| `ingest_events` | ±86 ribu baris, ±85 MB | ±13 GB | `MONITOR_RETENTION_DAYS` (MON-22) |
| `monitor_waveforms` | maks ±520 MB (tertahan) | ±2,6 GB | 24 jam |
| Arsip HL7 gateway | ±1 GB file (tertahan) | ±1 GB | 48 jam |

Tanpa B2, DB tumbuh ±1,3 GB/hari dan dump membesar setara. Dengan retensi 30 hari: tertahan di ±45 GB.
Angka ini batas atas (monitor menyala 24 jam); monitor yang dimatikan di antara pasien jauh lebih kecil.

### 5.4 Uji beban sebelum dibuka (B10)

Di server produksi, sebelum data nyata masuk (DB sintetis terpisah, lalu dihapus):
- 60 pengguna virtual, campuran: daftar kasus, detail kasus, Live Monitor (SSE), Reports; 15 menit.
- Lolos bila p95 < 500 ms untuk daftar/detail, tidak ada 5xx, `numbackends` < 80, CPU < 70%.
- Alat bebas (k6/hey) dijalankan dari laptop, tidak dipasang di server.

---

## 6. Security

### 6.1 Server

- [ ] SSH **hanya key**: `PasswordAuthentication no`, `PermitRootLogin no`. (Dev server sekarang masih password; jangan ditiru.)
- [ ] `unattended-upgrades` aktif; fail2ban untuk SSH.
- [ ] Docker melewati ufw: semua port container di-bind `127.0.0.1` (sudah: `HTTP_PORT`, console MinIO); hanya MLLP yang publik, dibatasi di firewall provider per IP kapal.
- [ ] Disk terenkripsi (enkripsi volume provider) atau SSE MinIO untuk lampiran — keputusan Pertamina.

### 6.2 Aplikasi (sudah ada, diverifikasi saat smoke test)

- JWT RS256 15 menit di memori; refresh token cookie `httpOnly`, `Secure`, `SameSite=Strict`, rotasi + batas idle 12 jam; password argon2; pembatas login per user+IP (429 `TOO_MANY_ATTEMPTS`).
- Hak akses di backend (role + cakupan kapal + penugasan), juga di list/cari/ekspor; Admin tanpa isi RME; Viewer tanpa identitas pasien (juga di file export).
- Event dan audit append-only (trigger); unduhan lampiran dan export diaudit.
- Lampiran: tipe dari isi file, `Content-Security-Policy: default-src 'none'` + `nosniff` saat diunduh; bucket privat, API S3 tidak dipublikasikan.
- Import: file berbahaya (makro, zip bomb, formula) ditolak; export menulis formula sebagai teks.
- Container API non-root; secret dari `.env`/file, tidak di image.
- `/docs` dan `/openapi.json` tidak diteruskan nginx (hanya `/v1`, `/.well-known`, `/health`).

### 6.3 Perlu ditambah sebelum go-live (B6, B7)

| Item | Kenapa | Cara |
| --- | --- | --- |
| HSTS | cegah downgrade ke HTTP | Caddyfile: `header Strict-Transport-Security "max-age=31536000"` (mulai `max-age=86400` seminggu pertama) |
| User MinIO khusus aplikasi | API sekarang memakai **root** MinIO (`MINIO_ROOT_*` = `S3_ACCESS_KEY`) | buat user + policy baca/tulis hanya bucket `medevac-attachments`, isi `S3_ACCESS_KEY/SECRET_KEY` terpisah |
| TTL token dari `.env` | dulu `docker-compose.yml` menulis 15/7/12 tetap | **selesai**: `${ACCESS_TOKEN_TTL_MIN:-15}` dst., contoh di `deploy/.env.example` |
| Log parameter DB | query lambat bisa mencatat nilai pasien | §3.3 `log_parameter_max_length=0` |
| Pin image MinIO | `:latest` berubah diam-diam | pin digest (`docker images --digests`) |
| Rotasi rahasia staging | password/key staging pernah ada di file teks dan chat | produksi memakai rahasia baru dari `setup.sh`, tidak disalin dari staging |
| Console MinIO | akses penuh ke semua file pasien | hanya lewat Caddy dengan allowlist IP VPN/kantor, atau tidak dibuka sama sekali |
| HL7 tanpa enkripsi | data vital lewat internet tanpa TLS | B8: persetujuan Pertamina; kontrol pengganti = firewall IP kapal + monitor terdaftar + data masuk RME hanya saat sesi terkonfirmasi |

### 6.4 Data

- Produksi hanya data nyata; staging hanya sintetis. Tidak ada salinan DB produksi ke staging/laptop.
- Akses `psql` produksi lewat `deploy/psql.sh` (SSH), dicatat siapa dan kenapa.
- Retensi audit dan RME mengikuti kebijakan Pertamina (belum diputuskan); data monitor mentah mengikuti B2.

---

## 7. Pemantauan minimum (N2)

| Apa | Cara sederhana | Alarm bila |
| --- | --- | --- |
| Aplikasi hidup | uptime check eksternal ke `/health` tiap 1 menit | 2 kali gagal berturut |
| Disk | cron `df` | > 80% |
| Backup | cron menulis status + ukuran; cek file terbaru di tujuan luar | tidak ada file baru > 7 jam |
| Container | `docker compose ps` / restart count | service tidak `Up`/`healthy` |
| Gateway | Log kiriman monitor + log gateway | monitor kapal aktif tanpa kiriman > `MONITOR_STALE_AFTER_SECONDS` |
| Query lambat | log PostgreSQL `log_min_duration_statement` | berulang > 500 ms |
| Sertifikat | Caddy memperbarui otomatis; uptime check memeriksa masa berlaku | < 14 hari |

Log container dibatasi 50 MB per service (sudah di compose). Log tidak boleh berisi data pasien, token, atau password (aturan 5).

---

## 8. Kontak dan keputusan saat go-live

| Peran | Nama | Kontak |
| --- | --- | --- |
| Penanggung jawab rilis | | |
| Admin server / TI | | |
| PJ Klinik | | |
| Alarm Center (pengguna kunci) | | |
| Vendor Contec | | |

Keputusan yang masih terbuka dan memengaruhi go-live: B2 (retensi), B8 (HL7 tanpa enkripsi), B9 (RPO/RTO),
lalu Q1 SLA, Q2 GPS, Q3 formulir klinis, Q7 lampiran di `docs/NEXT_TICKETS.md` §A.
