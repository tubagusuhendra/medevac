# INGEST_GATEWAY.md: Ingest Gateway Perangkat Kapal

Requirement dan rencana implementasi untuk penerimaan data dari perangkat kapal (monitor Contec, GPS).
Melengkapi `TECHNICAL.md` dan `Rancangan_Teknis_MEDSA_Kapal_Pertamina.md` (bagian **Data perangkat**).
Backlog terkait: **P0.05** (HL7 Contec), **P0.06** (GPS).
Menggantikan HL7-01/04/07/09 dan VR-18/19 di `docs/specs/VITAL_RECORDING.md` §Koneksi langsung Contec HL7 (jalur internet + TLS, bukan LAN/VPN; identitas utama dari header pesan, `devices.ip_address` tetap sebagai pengecekan + cadangan, D-10).

> **Digantikan oleh `docs/specs/GATEWAY_CONTEC.md` (11 Des 2026).** Dokumen ini catatan desain 10 Des (TLS lewat Nginx,
> gateway tipis, parsing di worker) dan tidak lagi berlaku untuk implementasi. Yang dipakai sekarang: MLLP tanpa
> enkripsi dibatasi firewall, gateway memeriksa IP kapal + MSH-4, antrean lokal, parsing di gateway,
> `POST /v1/ingest/monitor`. Ringkasan implementasi dan penyimpangan dari spec: `docs/TECHNICAL.md` §Gateway Contec.
>
> Status dokumen: **arsip**. Bagian bertanda `TODO(VENDOR)` atau `TODO(INFRA)` menunggu jawaban pihak luar.
> Jangan mengarang nilainya. Pakai default yang bisa dikonfigurasi.

---

## 1. Latar belakang dan masalah

Perangkat di kapal mengirim data ke aplikasi lewat **IP + port**. Kalau port aplikasi utama dibuka ke internet:

- HL7 lewat MLLP/TCP umumnya **tidak terenkripsi**, sehingga data vital pasien lewat internet sebagai teks biasa.
- Port terbuka akan dipindai bot. Parser HL7, API, dan DB jadi ikut terekspos.
- IP publik VSAT kapal bisa berubah atau berada di balik CGNAT, sehingga whitelist IP saja tidak cukup.
- Saat link satelit putus, data bisa hilang.

## 2. Keputusan

| # | Keputusan | Alasan |
| --- | --- | --- |
| D-1 | Data perangkat diterima oleh **Ingest Gateway**, yaitu service terpisah dari API utama | Isolasi: gateway diserang atau kebanjiran, API dan DB pasien tetap aman |
| D-2 | **Tidak ada instalasi apa pun di kapal** | Permintaan proyek |
| D-3 | Tahap awal: **satu server, dua stack Docker Compose terpisah** (`app` dan `ingest`) | Biaya rendah, deploy independen |
| D-4 | Gateway harus bisa **dipindah ke server sendiri** tanpa ubah kode | Persiapan produksi/pilot |
| D-5 | Gateway **tanpa DB**. Pesan mentah dikirim ke API (`POST /v1/ingest/raw`, `X-Api-Key`) yang menyimpannya di `ingest_events`; ACK `AA` hanya setelah API membalas 2xx. Parsing dan pencocokan dilakukan **worker** (keputusan 10 Des, menggantikan insert langsung lewat role `ingest_writer`) | Gateway tidak memegang kredensial DB dan tidak punya jalur ke DB; pindah server cukup lewat HTTPS (D-4). Hak gateway bila dibobol tetap sempit: hanya bisa menyimpan pesan mentah |
| D-6 | Kode gateway di folder **`medevac-gateway/`** (project Python sendiri: `pyproject.toml`, `uv.lock`, Dockerfile) dalam repo yang sama. Migrasi `ingest_events` dan worker tetap di `medevac-backend` (keputusan 10 Des, menggantikan "di dalam `medevac-backend`") | Image kecil tanpa FastAPI/secret API, batas import jelas, bisa dipindah server (D-4); skema DB tetap satu sumber |
| D-7 | Kapal mengirim **langsung ke Ingest Gateway lewat internet dengan TLS**. Device sudah dipastikan mendukung TLS. VPN tidak wajib | Data terenkripsi selama melewati internet, tanpa instalasi di kapal |
| D-8 | TLS diterminasi oleh **Nginx (modul `stream`)** di stack `ingest`. Container `ingest` tidak mem-publish port | TLS standar, allow/deny IP, limit koneksi, rotasi sertifikat tanpa ubah kode |
| D-9 | Nginx meneruskan IP asli kapal ke `ingest` lewat **PROXY protocol v1** | `source_ip` dan allowlist aplikasi tetap akurat |
| D-10 | `devices.ip_address` (HL7-03, keputusan client 12 Des) **tetap ada**, diisi IP **publik**. Peran: pengecekan (IP beda: ditahan), cadangan identitas bila header tanpa serial, info IP terakhir. Identitas utama tetap header pesan. Dicek oleh **worker**; gateway tidak membaca `devices` | Di balik NAT VSAT beberapa monitor bisa berbagi satu IP publik; IP lokal monitor tidak sampai ke server. Gateway tetap tanpa DB |
| D-11 | Auth device = **mTLS** di Nginx (sertifikat client per monitor), tanpa auth di isi pesan. Sampai vendor mengonfirmasi dukungan mTLS, auth **menyusul**; sementara hanya kontrol pengganti: firewall/allowlist IP kapal (IS-05, IG-04), device terdaftar + IP (IW-09), dan data baru masuk RME bila sesi monitor terkonfirmasi Site Medic + perekaman `RUNNING` (MON-04) | HL7/MLLP tidak punya field auth; device tidak bisa kirim API key. Risiko sementara: pengirim di jaringan kapal yang tahu serial monitor bisa menyuntik vital palsu selama perekaman berjalan |

### Jalur jaringan

| Opsi | Deskripsi | Status |
| --- | --- | --- |
| **Utama** | Internet + TLS ke Nginx stream, lalu `ingest`. Firewall membatasi ke IP publik kapal bila IP statis | **Dipakai** |
| Cadangan | VPN site-to-site atau private network VSAT | Hanya bila IP kapal tidak statis dan butuh pembatasan jaringan tambahan |

Desain aplikasi sama untuk kedua opsi. Yang berbeda hanya konfigurasi jaringan dan firewall.

---

## 3. Arsitektur

```
                          internet (VSAT), TLS 1.2+
[Monitor Contec] ─┐                                                           stack: medsa-ingest
                  ├── HL7/MLLP di dalam TLS ──► [Firewall: IP kapal] ─► [Nginx stream]
[GPS kapal]     ──┘                                                     - terminasi TLS
                                                                        - limit koneksi per IP
                                                                        - PROXY protocol ke ingest
                                                                              │ TCP (network internal)
                                                                              ▼
                                                  [Ingest Gateway]  (tanpa DB)
                                                  - terima + framing MLLP
                                                  - POST pesan mentah ke API
                                                  - balas ACK setelah API 2xx
                                                        │ HTTP + X-Api-Key (network medsa_ingest_net)
                                                        ▼
                                                  [FastAPI: POST /v1/ingest/raw]   stack: medsa-app
                                                        │ INSERT … ON CONFLICT DO NOTHING
                                                        ▼
                                                  [PostgreSQL 16]
                                                        ▲
                                                        │ SELECT … FOR UPDATE SKIP LOCKED
                                                  [Worker: ingest processor]
                                                  - parse HL7 / GPS
                                                  - dedup, cocokkan device_assignments
                                                  - monitor_readings / vessel_positions

[React SPA] ──HTTPS──► [FastAPI API] ──► [PostgreSQL 16]   (device tidak bisa menjangkau API langsung)
```

### Alur satu pesan

1. Device membuka koneksi TLS ke Nginx. Nginx menerminasi TLS lalu membuka koneksi TCP ke `ingest`, diawali header PROXY protocol berisi IP asli kapal.
2. Device mengirim pesan dalam frame MLLP. Gateway memvalidasi frame (ukuran, karakter awal/akhir) dan mengambil `MSH-10` (message control ID) serta identitas pengirim dari header pesan.
3. Gateway mengirim pesan mentah ke `POST /v1/ingest/raw`. API melakukan `INSERT … ON CONFLICT DO NOTHING` ke `ingest_events` (status `RECEIVED`).
4. Setelah API membalas 2xx, gateway membalas **ACK `AA`**. Pesan duplikat juga dibalas `AA` agar device berhenti mengirim ulang. API mati, 4xx, 5xx, atau timeout: ACK `AE`.
5. Worker mengambil baris `RECEIVED`, mem-parse, mencocokkan ke `device_assignments` berdasarkan waktu ukur, lalu menulis ke `monitor_readings` / `vessel_positions` dan mengubah status ke `PROCESSED`.
6. Device tidak dikenal, ambigu, atau `source_ip` tidak sama dengan `devices.ip_address`: status `HELD_UNKNOWN_DEVICE`. Admin mendaftarkan atau menautkan alat, lalu kiriman diproses ulang (sesuai Rancangan Teknis).

---

## 4. Requirement

Format kolom mengikuti `REQUIREMENTS.md`. Sumber: **RT** = Rancangan Teknis, **ARCH** = keputusan dokumen ini.

### 4.1 Gateway (penerimaan)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| IG-01 | Listener TCP dengan framing MLLP (start `0x0B`, end `0x1C 0x0D`). Host/port dari env | ARCH | S2+ |
| IG-02 | Batas ukuran pesan (`INGEST_MAX_MESSAGE_BYTES`); frame melebihi batas: koneksi ditutup, dicatat di log | ARCH | S2+ |
| IG-03 | Batas koneksi bersamaan (`INGEST_MAX_CONNECTIONS`) dan idle timeout (`INGEST_IDLE_TIMEOUT_SEC`) | ARCH | S2+ |
| IG-04 | Opsional: allowlist CIDR di level aplikasi (`INGEST_ALLOWED_CIDRS`), sebagai lapisan tambahan di atas firewall. Kosong = nonaktif | ARCH | S2+ |
| IG-05 | Setiap pesan valid tersimpan di `ingest_events` (lewat API, D-5) **sebelum** ACK dikirim. Gagal simpan (API tidak membalas 2xx dalam `INGEST_API_TIMEOUT_SEC`): ACK `AE`, tidak ada `AA` | RT, ARCH | S2+ |
| IG-06 | Dedup `(source_ref, source_event_id)` di API lewat `INSERT … ON CONFLICT DO NOTHING`; API membalas `stored: false`. Duplikat tetap dibalas `AA` | RT | S2+ |
| IG-07 | Pesan tidak bisa dibaca header-nya (MSH rusak): ACK `AE`, tidak disimpan, dicatat sebagai metrik `ingest_rejected` | ARCH | S2+ |
| IG-08 | Gateway **tidak** mem-parse isi klinis dan tidak punya akses DB (D-5) | ARCH | S2+ |
| IG-09 | Log JSON berisi `connection_id`, IP sumber, `source_event_id`, hasil (`stored`/`duplicate`/`rejected`). **Payload tidak pernah ditulis ke log** | RT, CLAUDE.md #5 | S2+ |
| IG-10 | Healthcheck: `python -m gateway.healthcheck` (cek port listen + `GET /health` API) untuk Docker `healthcheck` | ARCH | S2+ |
| IG-11 | Graceful shutdown: berhenti menerima koneksi baru, selesaikan pesan yang sedang diproses, lalu keluar | ARCH | S2+ |
| IG-12 | Protokol GPS: adapter terpisah di bawah `medevac-gateway/gateway/protocols/`. `TODO(VENDOR)`: protokol dan interval GPS | RT | S2+ |
| IG-13 | Listener membaca header **PROXY protocol v1** di awal koneksi untuk IP asli. Koneksi tanpa header PROXY yang valid langsung ditutup. Bisa dimatikan lewat `INGEST_PROXY_PROTOCOL=false` untuk development lokal | ARCH | S2+ |

### 4.2 Worker (pemrosesan)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| IW-01 | Polling `ingest_events` status `RECEIVED` dengan `FOR UPDATE SKIP LOCKED`, batch kecil (config) | RT, TECHNICAL | S2+ |
| IW-02 | Parse HL7 Contec dengan library dari Rancangan Teknis (`python-hl7` atau `hl7apy`, dipilih setelah sampel pesan vendor ada) | RT | S2+ |
| IW-03 | Cocokkan ke `device_assignments` berdasarkan identitas device + **waktu ukur** (bukan waktu terima) | RT | S2+ |
| IW-04 | Contec ke `monitor_readings` (staging). **Tidak** langsung ke `observations`; menunggu konfirmasi Site Medic (SM-28) | RT | S2+ |
| IW-05 | GPS ke `vessel_positions` | RT | S2+ |
| IW-06 | Device tidak dikenal ke status `HELD_UNKNOWN_DEVICE`; reprocess setelah Admin menautkan alat | RT | S2+ |
| IW-07 | Gagal parse ke status `FAILED` + `error_code`; tidak di-retry otomatis tanpa batas (maks `INGEST_MAX_ATTEMPTS`) | ARCH | S2+ |
| IW-08 | Metrik: jumlah per status, usia `RECEIVED` tertua, usia posisi GPS terakhir per kapal | RT (P0.10) | S2+ |
| IW-09 | Identitas dan pengecekan IP (D-10, HL7-03/04): cocokkan `source_ref` ke `devices.external_id`; bila header tanpa serial, cocokkan `source_ip` ke `devices.ip_address` hanya bila tepat satu device aktif memakai IP itu. Bila `ip_address` terisi dan ≠ `source_ip`: `HELD_UNKNOWN_DEVICE` + `error_code = IP_MISMATCH`. `ip_address` kosong = tanpa pengecekan | Client (12 Des), ARCH | S2+ |
| IW-10 | API Admin: "IP terakhir" dan "terakhir kirim" per device dari `ingest_events` (tanpa kolom tambahan), daftar kiriman tertahan (`GET /admin/ingest-events?status=`, tanpa `payload_raw`, IS-08) dan proses ulang | RT, Client (12 Des) | S2+ |

### 4.3 Keamanan dan deployment

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| IS-01 | Gateway tanpa kredensial DB. Satu-satunya hak: `POST /v1/ingest/raw` dengan API key gateway (server menyimpan SHA-256 saja). shortcut: key yang sama dengan `POST /v1/ingest/monitor-readings`; key per gateway = ADM-13 | ARCH | S2+ |
| IS-02 | Stack `medsa-ingest` terpisah dari `medsa-app`; hanya berbagi network `medsa_ingest_net` ke service `api` | ARCH | S2+ |
| IS-03 | Container `ingest` tidak bisa menjangkau `db`, `worker`, `minio` (network berbeda); hanya `api` | ARCH | S2+ |
| IS-04 | PostgreSQL tidak mem-publish port ke host | ARCH | S2+ |
| IS-05 | Firewall host: hanya `443` (web/API) dan port TLS ingest. Port TLS ingest dibatasi ke IP publik kapal bila IP statis. `TODO(INFRA)` | ARCH | S2+ |
| IS-06 | Limit resource container `ingest` (CPU, memori) agar banjir data tidak mengganggu API | ARCH | S2+ |
| IS-07 | Semua alamat dan kredensial dari env; tidak ada host yang di-hardcode (syarat D-4) | ARCH | S2+ |
| IS-08 | Admin hanya melihat kode ukur dan status `ingest_events`, **bukan** nilai vital (`payload_raw`) | RT | S2+ |
| IS-09 | Hanya TLS 1.2 dan 1.3. Koneksi TCP tanpa TLS dan versi lama ditolak di Nginx | ARCH | S2+ |
| IS-10 | Sertifikat server dan private key disimpan di luar repo (secret/volume), dengan jadwal rotasi sebelum kedaluwarsa. `TODO(VENDOR)`: CA yang dipercaya device | ARCH | S2+ |
| IS-11 | Container `ingest` hanya bisa dijangkau dari Nginx (network `ingest_internal`), tidak dari host atau internet | ARCH | S2+ |
| IS-12 | mTLS wajib (D-11): `ssl_verify_client on` dengan CA client milik proyek, satu sertifikat per monitor, CN = `devices.external_id`; cabut lewat CRL saat monitor hilang/diganti. Sebelum vendor konfirmasi: nonaktif, kontrol pengganti D-11 berlaku. `TODO(VENDOR)` | ARCH | S2+ |

### 4.4 Simulator

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| IM-01 | Script `python -m gateway.simulator` mengirim HL7 dan GPS palsu lewat MLLP | RT | S2+ |
| IM-02 | Skenario: normal, kiriman ganda, terlambat (waktu ukur lama), alat salah kapal, alat tak dikenal, putus koneksi di tengah frame, pesan terlalu besar | RT, ARCH | S2+ |

---

## 5. Data model

Tabel `ingest_events` ada di ERD (`id`, `device_id` nullable, `source_event_id`, `schema_version`, `received_at`, `status`) tetapi **belum dibuat** di migrasi mana pun (`001`..`014`; `014` hanya `monitor_readings`).
Dibuat lewat **migrasi Alembic baru** (`015_ingest_events`).

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| `id` | uuid PK | `gen_random_uuid()` |
| `device_id` | uuid FK nullable | Diisi **worker** saat pencocokan |
| `protocol` | text | `HL7_MLLP` / `GPS_<TBD>` |
| `source_ref` | text | Identitas pengirim dari header pesan (mis. MSH-3/MSH-4). `TODO(VENDOR)`: field mana yang berisi serial alat. Header kosong: gateway mengisi `ip:<source_ip>` supaya kunci dedup tetap per pengirim |
| `source_event_id` | text | ID pesan dari pengirim (HL7 `MSH-10`). `TODO(VENDOR)`: pastikan unik per alat |
| `schema_version` | text | Versi format pesan |
| `source_ip` | inet | IP sumber koneksi |
| `payload_raw` | text | Pesan mentah. Berisi data klinis, jadi tidak boleh di log/UI Admin |
| `received_at` | timestamptz | Waktu diterima gateway (UTC) |
| `status` | text | `RECEIVED` / `PROCESSED` / `HELD_UNKNOWN_DEVICE` / `FAILED` |
| `attempts` | int | Jumlah percobaan worker |
| `error_code` | text nullable | Kode gagal parse/pencocokan |
| `processed_at` | timestamptz nullable | Diisi worker |

Constraint:

- `UNIQUE (source_ref, source_event_id)`: kunci dedup (IG-06).
- `CHECK (status IN (...))`.
- Index parsial `WHERE status = 'RECEIVED'` untuk polling worker.

Penyimpanan oleh API (`vital_recording_service.store_raw`): `ON CONFLICT (source_ref, source_event_id) DO NOTHING RETURNING id`; tidak ada baris kembali = kiriman ulang.

---

## 6. Struktur kode

```
medevac-gateway/                 # project sendiri, image sendiri (D-6)
├── pyproject.toml, uv.lock      # pydantic-settings saja; HTTP ke API pakai urllib bawaan
├── Dockerfile                   # HEALTHCHECK + CMD python -m gateway.listener
├── .env.example                 # INGEST_*
├── gateway/
│   ├── listener.py              # IngestSettings (INGEST_*), log JSON, PROXY v1, limits, POST ke API, ACK
│   ├── mllp.py                  # framing MLLP, MSH-3/4/9/10/11/12 saja, ACK AA/AE
│   ├── healthcheck.py           # port + GET /health API; kirim PROXY UNKNOWN
│   └── simulator.py             # python -m gateway.simulator: HL7 sintetis, --tls, --resend, --late, --cut, --oversize
└── tests/                       # listener + simulator melawan API palsu (http.server), tanpa DB

medevac-backend/
├── migrations/versions/015_ingest_events.py   # tabel ingest_events
├── app/api/v1/vital_recordings.py             # POST /v1/ingest/raw (API key gateway)
└── app/worker/ingest_processor.py             # IW-01..IW-10, dari loop app/worker.py (tugas 6)
```

Status: tugas 1 (`015`), 2, 3, 4, 5 selesai di branch `feat/ingest-gateway`. Stack nyata: `deploy/ingest/` (compose, `nginx.conf.template`, `.env.example`), cara pasang di `deploy/ingest/README.md`. `make ingest` menjalankan listener lokal; `make test`/`lint`/`fmt` ikut mencakup `medevac-gateway`.

Catatan implementasi:

- Listener memakai `asyncio.start_server`. POST ke API (urllib, sync) dijalankan lewat `asyncio.to_thread`.
- Gateway tidak memakai amplop `ApiResponse` karena bukan endpoint HTTP JSON. Balasannya ACK HL7.
- Worker menulis `monitor_readings` lewat pipeline yang sama dengan `POST /v1/ingest/monitor-readings` (`vital_recording_service.ingest`, HL7-05), bukan insert sendiri. Fungsi itu melempar `DEVICE_UNKNOWN` dan commit sendiri; worker memetakan `DEVICE_UNKNOWN` ke `HELD_UNKNOWN_DEVICE`.
- Endpoint `POST /v1/ingest/monitor-readings` (API key) tetap ada untuk simulator `simulate_monitor.py` dan gateway HTTP lain.

---

## 7. Konfigurasi (env)

| Variabel | Contoh | Keterangan |
| --- | --- | --- |
| `INGEST_API_URL` | `http://api:8000` | Satu server: lewat `medsa_ingest_net`. Server sendiri: `https://<host API>` |
| `INGEST_API_KEY` | `***` | Key asli; API menyimpan SHA-256-nya di `GATEWAY_API_KEY_SHA256` |
| `INGEST_API_TIMEOUT_SEC` | `10` | Lewat batas ini: ACK `AE` |
| `INGEST_LISTEN_HOST` | `0.0.0.0` | |
| `INGEST_MLLP_PORT` | `2575` | Port internal `ingest` (hanya di network internal) |
| `INGEST_TLS_PORT` | `6661` | Port publik Nginx yang dituju device. Placeholder. `TODO(VENDOR)` |
| `INGEST_PROXY_PROTOCOL` | `true` | `false` hanya untuk development lokal tanpa Nginx |
| `INGEST_MAX_MESSAGE_BYTES` | `65536` | Listener uji vendor (`device_recording.pdf`) memakai 4 MB; naikkan bila sampel Contec (mis. waveform) lebih besar |
| `INGEST_MAX_CONNECTIONS` | `50` | |
| `INGEST_IDLE_TIMEOUT_SEC` | `300` | |
| `INGEST_ALLOWED_CIDRS` | `203.0.113.10/32` | IP publik kapal (contoh). Kosong = nonaktif (IG-04) |
| `INGEST_MAX_ATTEMPTS` | `5` | Untuk worker (IW-07) |
| `INGEST_WORKER_BATCH_SIZE` | `50` | |

Nilai contoh hanya default awal. Sesuaikan setelah ada data volume nyata.

---

## 8. Deployment

### Tahap 1: satu server, dua stack

File nyata, bukan contoh: `docker-compose.yml` (stack app) dan `deploy/ingest/` (`docker-compose.yml`, `nginx.conf.template`, `.env.example`). Cara pasang: `deploy/ingest/README.md`.

| Network | Anggota | Fungsi |
| --- | --- | --- |
| `internal` | db, api, worker, minio, migrate, web | Internal stack app |
| `medsa_ingest_net` (nama tetap, dibuat stack app) | api, ingest | Satu-satunya jalur ingest ke aplikasi (HTTP ke API) |
| `ingest_internal` | nginx, ingest | Nginx ke ingest; ingest tidak terekspos |

Catatan:

- Image resmi `nginx` sudah menyertakan modul `stream`. Template dirender ke `nginx.conf` utama (`NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx`), karena `conf.d/` berada di dalam blok `http`.
- Log Nginx hanya berisi IP, ukuran, dan durasi, tanpa isi pesan.
- Rotasi sertifikat: ganti file di `deploy/ingest/certs/`, lalu `nginx -s reload`.

Development lokal: `make up` (API) + `make ingest` (listener, `INGEST_PROXY_PROTOCOL=false`, `INGEST_API_URL=http://localhost:8000`).

### Tahap 2: pindah ke server sendiri

1. Salin folder `ingest/` (termasuk `certs/`) ke server baru, jalankan image dengan versi yang sama.
2. Set `INGEST_API_URL=https://<host API>` (lewat Caddy/HTTPS yang sudah ada). DB tetap tertutup.
3. Hapus network `medsa_ingest_net` dari stack ingest di server baru.
4. Arahkan device ke server baru. Bila device memakai hostname, cukup ubah DNS. Bila hanya IP, ubah konfigurasi device dan pastikan sertifikat mencakup IP baru.
5. Matikan stack ingest di server lama.

Tidak ada perubahan kode (syarat D-4 / IS-07).

---

## 9. Testing

| Level | Wajib mencakup |
| --- | --- |
| Unit | Framing MLLP (frame utuh, terpotong, tanpa end byte, melebihi batas); pembuatan ACK AA/AE; ekstraksi MSH-3/4/10; parsing PROXY v1 (valid, rusak, tidak ada) |
| TLS (compose) | Koneksi TCP polos ke port TLS ditolak; TLS 1.0/1.1 ditolak; TLS 1.2/1.3 diterima; `source_ip` tersimpan = IP klien, bukan IP Nginx |
| Gateway (socket asli, API palsu) | Kirim 2x: dua ACK `AA`; API mati / 4xx / 5xx / key salah: ACK `AE`; isi POST sesuai header |
| API (PostgreSQL asli) | `POST /v1/ingest/raw`: simpan + kirim ulang `stored: false` satu baris; tanpa/salah key 401; validasi 422 |
| Worker | Pencocokan berdasarkan waktu ukur; alat tak dikenal: `HELD_UNKNOWN_DEVICE`; reprocess setelah ditautkan; gagal parse: `FAILED` setelah batas attempt; Contec **tidak** masuk `observations` |
| Simulator (E2E) | Semua skenario IM-02 lewat gateway yang berjalan di compose |
| Log | Tidak ada payload HL7 di output log (assert pada captured log) |

Sesuai `TECHNICAL.md`: test tidak memakai SQLite.

---

## 10. Rencana kerja

| # | Tugas | Output | Bergantung pada |
| --- | --- | --- | --- |
| 1 | Migrasi `ingest_events` + `POST /v1/ingest/raw` | Revisi Alembic baru + endpoint | - |
| 1b | VR-17: `devices.ip_address` (`inet`, nullable) + form Admin master device + kolom IP terakhir/terakhir kirim (IW-10) | Migrasi + API + UI | 1 |
| 2 | `mllp.py` + `header.py` + unit test | Framing dan ACK | - |
| 3 | `repository.py` + `listener.py` + `config.py` + test integrasi | Gateway menerima dan menyimpan | 1, 2 |
| 4 | `simulator.py` dengan sampel HL7 sintetis | Bisa uji tanpa alat fisik | 2 |
| 5 | `proxy_protocol.py`, `healthcheck.py`, Dockerfile entrypoint, `ingest/docker-compose.yml` + `nginx.conf` (sertifikat self-signed untuk dev), `make` target | Stack ingest + TLS jalan | 3 |
| 6 | `worker/ingest_processor.py` (HL7 Contec, IW-09) + test | Data masuk `monitor_readings` | 1, 1b, sampel vendor |
| 7 | Adapter GPS + `vessel_positions` | Data posisi kapal | Protokol GPS vendor |
| 8 | Metrik dan pemantauan (IW-08) | Usia data, jumlah per status | 6 |
| 9 | Sertifikat produksi, firewall (whitelist IP kapal), konfigurasi tujuan di device | Device terhubung | Jawaban vendor + infra |

Tugas 1–5 bisa dikerjakan sekarang tanpa menunggu vendor.

---

## 11. Keputusan terbuka

| Pihak | Pertanyaan | Berdampak ke |
| --- | --- | --- |
| Vendor Contec | Transport di dalam TLS: MLLP/TCP atau HTTP? | IG-01 |
| Vendor Contec | Versi TLS yang didukung (minimal 1.2)? | IS-09 |
| Vendor Contec | CA mana yang dipercaya device: CA publik bawaan, atau CA sendiri yang bisa di-upload ke device? | IS-10, cara terbit sertifikat |
| Vendor Contec | Tujuan bisa hostname atau hanya IP? (bila hanya IP, sertifikat harus mencantumkan IP di SAN) | Sertifikat, migrasi server |
| Vendor Contec | Mendukung sertifikat client (mTLS)? Format upload sertifikat + key ke monitor? **Pemblokir go-live** (D-11) | IS-12 |
| Vendor Contec | Port tujuan default? | `INGEST_TLS_PORT` |
| Vendor Contec | Field HL7 yang berisi serial alat; `MSH-10` unik per alat? Tanpa serial, identitas jatuh ke IP (satu monitor per IP publik) | `source_ref`, dedup, IW-09 |
| Pertamina / provider VSAT | Berapa monitor per kapal di belakang satu IP publik? IP statis atau CGNAT? Bila CGNAT, `ip_address` hanya info (tidak bisa dicek) | D-10, IW-09 |
| Vendor Contec | Device menyimpan dan kirim ulang saat koneksi putus? Mekanisme ACK yang diharapkan? | Risiko kehilangan data |
| Vendor Contec | Sampel pesan HL7 asli (data sintetis) | IW-02, simulator |
| Vendor GPS | Protokol, interval kirim, field opsional | IG-12, IW-05 |
| Pertamina / provider VSAT | IP publik VSAT tiap kapal statis? (untuk whitelist firewall) | IS-05 |
| Pertamina / IT kapal | Firewall kapal mengizinkan koneksi keluar ke port TLS ingest? | Konektivitas |
| Pertamina / legal | Konfirmasi pengiriman data kesehatan lewat internet dengan TLS sesuai kebijakan (UU PDP) | Kepatuhan |

---

## 12. Perubahan ke dokumen lain

- [x] `TECHNICAL.md` §1 Arsitektur: rujukan ke dokumen ini (env `INGEST_*` ada di §7 dokumen ini; TECHNICAL tidak punya bagian konfigurasi/keputusan terbuka).
- [x] `REQUIREMENTS.md`: MON-07 dan baris Vendor §14 merujuk dokumen ini.
- [x] `specs/VITAL_RECORDING.md`: HL7-01/02/03/04/07/09, VR-17..19, HL7-UAT, pertanyaan 8 diselaraskan.
- [x] `STATUS.md`: log keputusan 10 Des + langkah berikutnya.
- [x] `deploy/ingest/README.md`: deploy staging; `deploy/README.md` merujuk ke sana.
