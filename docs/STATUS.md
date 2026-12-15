# STATUS — lanjut dari sini

Satu file ini cukup untuk melanjutkan kerja di mesin lain. Baca dulu, baru buka kode yang disebut di "Langkah berikutnya".
Terakhir diperbarui: 15 Des 2026, branch **`fix/waveform-live`** (= `feat/data-export-import` + 3 commit). Migrasi terakhir: `022`.

## Mulai di sini (rekap 15 Des)

### Sesi berikutnya: langsung kerjakan ini

Branch kerja: **`chore/go-live`** (di atas `feat/report-export` → `fix/waveform-live` → `feat/data-export-import`), sudah di-push, belum ada PR.
Checklist go-live: `docs/GO_LIVE.md` §0 (B3, B4, B5, B6 selesai di kode).

1. **MON-22 retensi data monitor (go-live B2)**, rincian `NEXT_TICKETS.md` §MON-22:
   - `MONITOR_RETENTION_DAYS` di `config.py`, **default 0 = tidak menghapus** + `TODO(SOP)`; teruskan di `docker-compose.yml` (anchor `api-env`) dan `deploy/.env.example`.
   - Migrasi `023`: `forbid_mutation()` (dibuat di `001_core.py:23`) tetap menolak UPDATE; DELETE hanya bila `current_setting('medevac.retention', true) = 'on'`. Index `received_at` di `monitor_readings` dan `ingest_events` bila belum ada (cek `020`).
   - Job di `app/worker.py` setelah `purge_waveforms` (pola sama, `vital_recording_service.py:821`): `SET LOCAL medevac.retention = 'on'`, hapus `monitor_readings` lebih tua dari N hari **kecuali** yang dirujuk `observations.monitor_reading_id`, lalu `ingest_events` tanpa reading/waveform, lalu `gateway_rejections` lebih tua dari N hari. Batch ±10.000 baris per tick; log hanya jumlah.
   - Test: data lama terhapus, reading yang dipakai `observations` utuh, DELETE biasa tetap ditolak trigger, default 0 tidak menghapus.
2. **B7 hardening**: HSTS di `deploy/Caddyfile.example`; setelan PostgreSQL `GO_LIVE.md` §3.3 sebagai `command` service `db`; user MinIO khusus aplikasi (bukan root) untuk `S3_ACCESS_KEY`; pin digest image MinIO.
3. Buka PR `chore/go-live`, lalu urutan merge #25 → #26 → #27 → PR go-live → #22, #23 ke `main`.

Tertunda dari sesi 15 Des (keputusan user): tile NIBP selalu DATA LAMA (diukur berkala, batas 60 s untuk semua parameter, `vitals.ts:30`); usulan: NIBP tampilkan jam ukur tanpa label, atau batas sendiri dari PJ Klinik. Kode Contec 18/2/25/56–59 dibiarkan tak dipetakan; pertanyaan vendor kode 58/59 + tiket "Abaikan kode" di Log kiriman monitor belum ditulis.

### Branch dan PR

| Branch | Isi | PR | Status |
| --- | --- | --- | --- |
| `main` | Semua kerja s.d. 8 Des: alur web, lampiran MinIO, GPS, paging My cases/Reports, modal konfirmasi, AC buat kasus Site Medic (ACS), footer disclaimer | #14–#21 | merged |
| `feat/vital-recording` | Perekaman vital + riwayat assessment (VR-00..14) | #22 → `main` | **open** |
| `feat/ingest-gateway` | Gateway Contec G1–G7 + SSE, berisi `feat/vital-recording` | #23 → `main` | **open**, menunggu #22 |
| `feat/gateway-vessel-monitor-setup` | Integrasi Contec MON-xx (Kapal & monitor, Log kiriman monitor, waveform, migrasi 016–020) | #24 → `feat/ingest-gateway` | merged ke `feat/ingest-gateway` |
| `feat/data-export-import` | P1.14 export/import master + ganti password (migrasi 021–022); 22 commit di atas `feat/ingest-gateway` | #25 → `feat/ingest-gateway` | **open** |
| `fix/waveform-live` | 5 commit di atas `feat/data-export-import`: query antrean gateway, `inspect_queue`, AC tanpa tren vital, MON-27 satuan `?` | #26 → `feat/data-export-import` | **open** |
| `feat/report-export` | P1.16 export laporan `.xlsx` (di atas `fix/waveform-live`) | PR P1.16 → `fix/waveform-live` | **open** |

Urutan merge: #25 → `feat/ingest-gateway`, PR `fix/waveform-live`, lalu #22 → `main`, lalu #23 → `main`. Merge commit.

### Selesai 12–15 Des

- **P1.14 Export/import master** (`.xlsx` per menu admin termasuk Integrasi perangkat, riwayat impor, wajib ganti password untuk user impor): PR #25. Spec `docs/specs/DATA_EXPORT_IMPORT.md`.
- **Integrasi Contec** MON-07/08/10/12/13/17/21/23/24/25/31 selesai (rincian + sisa di `NEXT_TICKETS.md` §Integrasi monitor Contec). Pertanyaan vendor siap kirim: `docs/PERTANYAAN_VENDOR_CONTEC.md`.
- Perbaikan UI: chip SLA jam+menit, tanpa halaman kosong di bawah footer AC/Assessment, sentinel Contec 32767 dibuang.

### Selesai 10–11 Des: Gateway Contec (`docs/specs/GATEWAY_CONTEC.md`)

Desain 10 Des (`docs/INGEST_GATEWAY.md`: TLS lewat Nginx, gateway tipis, parsing di worker) sudah **diarsipkan**; yang berlaku spec 11 Des. Ringkasan implementasi dan penyimpangan yang disepakati: `docs/TECHNICAL.md` §Gateway Contec.

| Slice | Isi | Commit |
| Spec | Docx spec gateway → `docs/specs/GATEWAY_CONTEC.md` + 2 diagram (`docs/specs/img/`); docx dihapus | `f3531cc`, `b7397a8` |
| G1–G2 API | Migrasi `015`: `gateway_vessels`, `gateway_vessel_ips`, `gateway_devices`, `measure_code_map`, `ingest_events`, `monitor_readings.ingest_event_id`; `GET /v1/ingest/registry`, `POST /v1/ingest/monitor` (Bearer/X-Api-Key, dedup per monitor + MSH-10, penempatan pada waktu ukur) | `f69a93d` |
| G3–G5 Gateway | `medevac-gateway/` (project + image sendiri, tanpa DB): cek IP kapal + MSH-4, ACK `AA`/`AE`/`AR`, batas frekuensi, antrean SQLite sebelum `AA`, OBX → JSON + UTC, kirim ulang bertahap; deploy `deploy/ingest/` MLLP polos tanpa Nginx/TLS | `e5c4b07`, `80bf5f8` |
| G6 Admin | Menu **Integrasi perangkat** (`/gateway`): IP kapal, monitor, kode parameter, Log kiriman monitor; gateway melapor penolakan (`POST /v1/ingest/rejections`) | `ca407e8` |
| G7 Assessment | `GET /cases/{id}/monitor-feed` (NO_DATA/UNLINKED/LINKED/STALE; pratinjau hanya Site Medic), `POST /cases/{id}/import-monitor` (Simpan vital ke assessment, tanpa ganda); kartu di Site Medic, tampilan langsung AC/dokter | `de67f2e` |
| SSE | `GET /cases/{id}/vitals/stream` (trigger `NOTIFY`, event tanpa data, maks 1/detik); polling 60 s saat hidup, 7 s saat putus | `c2976ff` |
| Perbaikan | nginx `web` resolve `api` per request (login 502 setelah `api` dibuat ulang); log gateway menyertakan status HTTP; tabel master tidak melebar di ponsel | `da214e2`, `c788db3`, `ca407e8` |

Diuji ujung ke ujung di Docker (stack app + gateway asli + simulator HL7): GW-01/03/04/05/06/08/09, login, SSE lewat nginx (~1,7 detik dari HL7 ke browser). Browser (Chromium 1366/390 px): layar gateway axe 0; layar Assessment hanya temuan lama.

**Deploy staging** (`deploy/ingest/README.md`): migrasi `015` berubah beberapa kali (belum rilis) → `alembic downgrade 014 && alembic upgrade head` sekali, lalu `bash deploy/seed.sh` (mengisi registry). Env baru `MONITOR_STALE_AFTER_SECONDS` (default 300 di compose). Firewall provider: port MLLP (`INGEST_MLLP_PORT`, default 2575) hanya dari IP kapal; Docker melewati ufw. Stack gateway lama (nginx + ingest) dimatikan: `$IC down`.

### Selesai 9 Des: perekaman vital dan riwayat (`docs/specs/VITAL_RECORDING.md`)

| Bagian | Isi | Commit |
| --- | --- | --- |
| Spec + keputusan | PDF dikonversi ke markdown, dibandingkan dengan requirement lama, keputusan K-1..K-7 (kode Inggris, AC boleh lihat riwayat lengkap, encounter otomatis, AC rekam kapan saja, dokter setelah menerima) | `980aaa8` |
| Sesi monitor + perekaman (VR-01..05) | Migrasi `013`; Site Medic konfirmasi monitor; mulai/hentikan rekam; satu perekaman berjalan per pasien/monitor (index DB); auto-stop saat sesi diakhiri; user `system` untuk event otomatis | `27dee26` |
| UI panel (VR-10, VR-13) | Panel Perekaman vital di AC (tab Assessment) dan dokter (tab Vital Sign & EKG); kartu monitor + banner di Site Medic | `5736891` |
| Ingest + job (VR-00, VR-06, VR-14) | Migrasi `014` (`monitor_readings`, `observations` append-only); `POST /v1/ingest/monitor-readings` (API key gateway); worker `make worker` / service `worker`; simulator `simulate_monitor.py` | `ca9572f` |
| Grafik + Riwayat (VR-07/08/11/12) | `GET /cases/{id}/observations`, `GET /cases/{id}/history` (dibaca = diaudit); grafik SVG per parameter (pita perekaman, celah tidak disambung, tabel); tab Riwayat di AC, dokter, Site Medic | `79b92ee` |

**Deploy:** env baru wajib `VITAL_RECORDING_MIN_MINUTES`, `VITAL_RECORDING_MAX_MINUTES`, `VITAL_RECORDING_INTERVAL_SECONDS`, `GATEWAY_API_KEY_SHA256` (`.env` server lama harus ditambah manual; `deploy/setup.sh` membuatnya untuk instalasi baru). Jalankan migrasi `013`, `014` dan service `worker`.

### Implementasi berikutnya (urut)

Go-live produksi: checklist go/no-go, deploy, pooling, backup, performance, security di **`docs/GO_LIVE.md`**.

| # | Tiket | Kenapa sekarang | Mulai dari |
| --- | --- | --- | --- |
| 1 | **Review + merge PR** #25, buka PR `fix/waveform-live`, lalu #22 dan #23 → `main` | Semua fitur selesai, `main` tertinggal 102 commit | `gh pr list` |
| 0 | **Deploy gateway (MON-27)**: suhu (TEMP/T2/TD) tidak tersimpan sejak 14 Des 03:49 UTC; perbaikan di `fix/waveform-live` | Data klinis hilang di staging | `cd deploy/ingest && docker compose up -d --build`, lalu cek label DATA LAMA hilang |
| 1a | ~~Deploy + UAT gateway di staging~~ **Selesai** (15 Des). Staging: `/opt/medevac` di `fix/waveform-live` `696b0a3`, migrasi `022`, `medsa-ingest-gateway` healthy | | |
| 2 | **VR-15 UAT perekaman** dengan bukti per ID (VR-UAT-01..13, RA-UAT-01..05) di dev server | Fitur klinis; perlu bukti sebelum dipakai | `docs/specs/VITAL_RECORDING.md` §Kriteria penerimaan + `simulate_monitor.py` |
| 4 | ~~P1.16 Export laporan `.xlsx`~~ **Selesai** di `feat/report-export` (di atas `fix/waveform-live`), PR terbuka | | |
| 5 | ~~P1.15 Backup lengkap~~ **Skrip selesai** (`chore/go-live`); TI: tujuan luar server + uji restore | | `docs/GO_LIVE.md` §4 |
| 6 | P1.03 Addendum klinis, P1.06 Audit IP/Device, P1.10 Reset demo, P1.11 Sesi aktif | Siap | `NEXT_TICKETS.md` |
| — | Tertahan: P1.04 SLA (Q1), P1.07 ambang GPS (Q2), P1.08 formulir klinis (Q3), P1.13 (Q8); format HL7 Contec (vendor) untuk gateway asli; ingest GPS kapal P0.06 | | `NEXT_TICKETS.md` §A |
| 6a | Gateway: MON-14/15/16 (RATE_LIMITED + FAILED tampil di Log kiriman monitor, kirim ulang tanpa SQL), MON-27 satuan `?`, MON-30 CI gateway | Data hilang tidak terlihat | `NEXT_TICKETS.md` §Integrasi monitor Contec |
| — | Tertahan: MON-22 retensi data monitor (PJ Klinik + Pertamina), MON-09/10/11/29 (vendor), MON-28 (keputusan T2/TD/EtCO2) | | `NEXT_TICKETS.md` |
| 7 | Gateway: proses ulang pesan monitor tak dikenal setelah didaftarkan (mentah ada di antrean gateway, status `UNKNOWN_DEVICE`); How-to Admin → rekam vital untuk tim | Spec "Log kiriman monitor" | `medevac-gateway/gateway/store.py`, `docs/TECHNICAL.md` §Gateway Contec |
| — | Tertahan vendor/infra gateway: dokumen HL7 resmi Contec (MSH-4, kode OBX, kirim ulang saat `AE`), IP publik statis 5 kapal, port yang disepakati, persetujuan keamanan Pertamina untuk HL7 tanpa enkripsi | | `docs/specs/GATEWAY_CONTEC.md` §Pertanyaan terbuka |

### Perlu dicek di dev server

- Console MinIO masih bisa dibuka dari IP `36.67.216.250` (7 Des). Bila bukan IP tim, perbaiki `remote_ip` di `/etc/caddy/Caddyfile` server.
- Posisi kapal untuk `geo_check` sementara hanya dari `POST /v1/cases/{id}/position` (Alarm Center, belum ada tombol UI).
- Setelah deploy `feat/vital-recording`: `docker compose ps` harus menampilkan `worker` berjalan; key gateway dicetak sekali oleh `setup.sh` (simpan di gateway).
- Staging sempat menjalankan gateway versi 10 Des (TLS, stack `nginx` + `ingest`) dan key gateway sudah diganti 10 Des; setelah deploy versi 11 Des matikan stack lama dan pastikan `INGEST_API_KEY` cocok dengan `GATEWAY_API_KEY_SHA256`.
- SSE (`/v1/cases/{id}/vitals/stream`) belum dicek lewat Caddy; bila event telat, periksa buffering Caddy.

### Arsip rekap 7 Des

Branch `feat/design-handoff`, `feat/geo-location`, `feat/my-cases-paging`, `feat/modal-dialog` sudah merged ke `main` (PR #16–#21, 9 Des). Test FE HEIC sudah hijau (`b9035ce`).

## Cara baca dokumen (urutan)

1. File ini.
2. `docs/design/HANDOFF_FRONTEND.md` §4–§9: spec kerja aktif (domain, aksi A1–A17, layar, urutan langkah, default konflik).
3. `docs/TECHNICAL.md` §5–§7: kode status, transisi, endpoint yang **sudah dibangun**.
4. `docs/REQUIREMENTS.md` §0.1 dan §15: aturan web (source of truth). Bagian bertanda **DIGANTI** hanya riwayat.
5. Perilaku UI: `docs/design/prototype/prototype-logic.js` + https://case-medic-flow.vercel.app.

## Setup di laptop baru

1. `git fetch && git checkout feat/ingest-gateway` (berisi juga `feat/vital-recording`; `main` untuk kerja di luar fitur ini).
2. `uv` (`curl -LsSf https://astral.sh/uv/install.sh | sh`), lalu `cd medevac-backend && uv sync --frozen`.
3. `medevac-backend/.env` dari `.env.example`: DB, `TEST_DATABASE_URL`, `SEED_USER_PASSWORD`, key JWT (lihat komentar), `GEO_MISMATCH_KM=5`, blok `S3_*` + `ATTACHMENT_*`, `VITAL_RECORDING_*`, `GATEWAY_API_KEY_SHA256` (SHA-256 dari key yang dipakai `simulate_monitor.py`). MinIO: pakai server staging, atau MinIO lokal (`docs/HOWTO_ATTACHMENTS.md`). `TEST_S3_BUCKET` kosong = 10 test lampiran di-skip. `.env` dan `.secrets/` tidak di-commit.
4. PostgreSQL 16 lokal, dua DB (dev + test). `make migrate && make seed` (opsional `make seed-cases`). Migrasi terakhir: `015`. Gateway lokal: `cp medevac-gateway/.env.example medevac-gateway/.env`, isi `INGEST_API_KEY`, `make ingest`, kirim dengan `cd medevac-gateway && uv run python -m gateway.simulator --device VSL-001-MONITOR` (IP pengirim harus terdaftar di Integrasi perangkat). Perekaman vital lokal: `make up` + `make worker`, data monitor dari `GATEWAY_API_KEY=… python simulate_monitor.py VSL-001-MONITOR`.
5. `cd medevac-frontend && npm ci`.
6. Cek: `make lint && make test` (11 Des: backend 339, gateway 24, frontend 169 lulus). `pytest` me-reset DB test: jangan dijalankan bersamaan dengan uji manual di DB yang sama.
7. Geolocation hanya jalan di `localhost` atau HTTPS. Uji dari HP: dev server `https://103-54-170-156.sslip.io`.

## Progres HANDOFF §8

| # | Langkah | Status | Commit |
| --- | --- | --- | --- |
| 1 | Tokens + komponen dasar (AppShell, Badges, Stepper, CaseHeader, SlaChips, KvCard, FormGrid, DataTable, DeviceTodo) | Selesai | `e0a9705` |
| 2 | `features/cases/domain.ts` + 46 unit test | Selesai | `4da30e3` |
| 3 | Backend: migrasi `010`, aksi A1–A17, work log, audit, test | Selesai | `d2e460a` |
| 4 | `make gen-client` + hooks TanStack Query + selaraskan FE ke kode API | Selesai | `a61a33a`, langkah 4b |
| 5 | Site Medic page (§6.2) | Selesai | langkah 5 |
| 6 | Alarm Center page (§6.3, 10 tab) | Selesai | langkah 6 |
| 7 | Doctor page (§6.4) | Selesai | langkah 7 |
| 8 | Roles, Reports, Admin, Monitor (+ endpoint `/v1/reports/*`) | Selesai | `da770a4`, `e9ea524`, `bc94f31`, langkah 8 |
| 9 | E2E Playwright alur penuh | Selesai | langkah 9 |

## Langkah berikutnya (arsip 4 Des, lihat "Mulai di sini")

Semua langkah HANDOFF §8 selesai. User dan User Role (`/users`, menu Admin "User"), master jadwal dokter dan perangkat (`/master/duty-shifts|devices`) sudah ada (migrasi `011`); belum: formulir klinis, aturan SLA dan GPS (SOP). Lampiran kasus (P1.02) selesai: butuh MinIO lokal untuk dev/test, lihat **`docs/HOWTO_ATTACHMENTS.md`**. Tiket berikutnya + pertanyaan yang menunggu keputusan: **`docs/NEXT_TICKETS.md`** (P1.01–P1.13, termasuk lampiran MinIO P1.02).

Catatan langkah 9 (E2E):
- `make e2e` (= `cd medevac-frontend && npm run e2e`). Sekali saja: `npx playwright install chromium`.
- `playwright.config.ts` membaca `medevac-backend/.env`, **reset + seed `TEST_DATABASE_URL`**, menjalankan backend `:8001` dan Vite `:5174` (`--bypass-lock`, boleh bersamaan dengan `npm run dev`). Menolak bila DB test = DB dev.
- `e2e/full-flow.spec.ts`: medic1 draft → submit → alarm1 claim → Request More Information → medic1 resubmit → escalate tanpa dokter (toast) lalu dengan dokter.utama → dokter Recommend Evacuation + submit → AC Pasien Dijemput → Confirm Hospital Handover → Close Case → Final Report.
- Vitest hanya `src/**/*.test.*`; `e2e/` hanya Playwright. Belum di CI (butuh PostgreSQL di runner).

Catatan langkah 8 (roles/admin/monitor):
- Grup sidebar WORKSPACE (Roles `/roles`, Monitor `/monitor`) untuk semua role; ADMIN dapat menu Admin `/admin` + Master data.
- `/` mengarah ke `ROLE_HOME` (`features/roles/RolesPage.tsx`); role tanpa halaman (PJ Klinik) ke `/roles`. Menu "Kelengkapan RME" PJ Klinik ditandai `soon`.
- Roles: kartu hanya untuk konteks milik akun (`session.contexts`), masuk lewat `selectContext`. Reset data tampil hanya `VITE_DEMO_MODE=true` (tombol masih disabled, belum ada endpoint reset).
- `GET /v1/doctors/on-duty` kini juga untuk ADMIN (hanya nama dokter, tanpa RME) untuk kartu Dokter Spesialis di `/admin`.
- Admin: kartu Users, Clinics, Beds, thresholds, API keys, alarm codes, sessions = empty state (belum ada API).

Catatan langkah 8 (reports):
- `/v1/reports/*`: scope kapal sama seperti `/v1/cases`; Viewer tidak pernah menerima `patient_name`/`nip`/`hospital`/`assigned_doctor`.
- Role baca: ALARM_CENTER, VIEWER. Viewer home = `/reports`.
- Export (`POST /v1/reports/export`) tercatat sebagai audit `EXPORT_REPORT`; FE Export PDF/Print memakai dialog print browser, Excel juga memanggil endpoint ini (CSV belum dibuat, `TODO`).

Catatan langkah 7:
- Dokter masuk ke `/doctor`. Antrean dari `GET /v1/doctors/me/cases` (ditambah `priority_code`, `severity_code`, `patient_name`, `site_name`, `clinical_submitted`); hanya penugasan aktif dengan status Escalated/In Progress.
- **Keputusan: tidak ada tombol terima/tolak penugasan di UI** (ikut web, HANDOFF §9 pola sama dengan Reopen/Takeover). Endpoint `POST /v1/doctor-assignments/{id}/actions` (ACCEPT/DECLINE/REASSIGN) tetap ada di API.
- **Menu lama dihapus**: Lapor Cepat (`/quick-reports`), Laporan masuk / catat telepon (`/intake`), detail kasus lama (`/cases/:id`), Konsultasi dokter lama, placeholder Kelengkapan RME. Endpoint `/v1/intake-reports` tetap ada di backend (dipakai `POST /v1/cases` dari laporan); belum ada layar catat telepon di alur web — bila dibutuhkan, tambahkan sebagai tombol di Alarm Center.

Catatan langkah 6:
- Alarm Center masuk ke `/alarm-center`. Layar lama (catat telepon + laporan masuk tanpa case) pindah ke `/intake` (menu "Laporan masuk"); `/cases/:id` lama tetap ada.
- Buka case NEW = `CLAIM` otomatis; 409 → toast "Case sudah diambil operator lain.".
- Keputusan review: simpan `review` dulu (PATCH) lalu aksi. Escalate memakai dokter jaga dari `/v1/doctors/on-duty`.
- Shortcut: rata-rata waktu di Executive View = "—" (butuh `/v1/reports`, langkah 8); Final Report PDF = dialog print browser.

## Kontrak backend yang sudah jadi (ringkas)

- Status `NEW, ASSIGNED, PENDING_INFORMATION, ESCALATED, IN_PROGRESS, RESOLVED, CLOSED`; "Info Returned" = `NEW` + `info_returned_at`; draft = `submitted_at` null.
- `POST /v1/cases/drafts` (SM) · `PATCH /v1/cases/{id}` (bagian form per role) · `DELETE /v1/cases/{id}` (draft belum dikirim) · `POST /v1/cases/{id}/actions` · `GET/POST /v1/cases/{id}/work-logs` · `GET /v1/cases/{id}/audit` · `GET /v1/cases/{id}/events` (timeline).
- Aksi: `SUBMIT_ASSESSMENT` (SM), `CLAIM`, `RESOLVE`, `REQUEST_INFO`, `ESCALATE` (`doctor_id` atau `review.assigned_doctor_id`), `PROCEED_EVACUATION`, `CLOSE` (`reason` = Closure Notes), `SUBMIT_CLINICAL` (dokter aktif), `UPDATE_EVACUATION` (`evacuation_status`), `CONFIRM_HANDOVER`. Detail: `TECHNICAL.md` §6.
- Kode di DB/API Inggris (`snake_case` field: `employee_id`, `site_name`, `diagnosis_primary` …); daftar lengkap di schema Pydantic `app/api/v1/cases.py`.

## Log keputusan

| Tanggal | Keputusan |
| --- | --- |
| 3 Des | Web case-medic-flow = source of truth (REQUIREMENTS §0.1). |
| 4 Des | Status model RT (`NEW_REPORT` … `READY_TO_CLOSE`, `MARK_READY`, `RESUME`, `CHANGE_PRIORITY`) diganti status web lewat migrasi `010`; data lama dipetakan. |
| 4 Des | Prioritas P1–P4 + severity Kritis/Observasi/Stabil; Merah/Kuning/Hijau dihapus. Nomor kasus baru `MED-YYYY-NNNNNN`. |
| 4 Des | `SUBMIT_CLINICAL` hanya dari Escalated (prototipe: kapan saja). |
| 4 Des | Close Case wajib Closure Notes; delete hanya draft belum dikirim (`TODO(SOP)`). |
| 4 Des | CLAIM ulang oleh PIC sama boleh (ack info return); operator lain 409. |
| 4 Des | FE: `domain.ts` tetap memakai label web; konversi kode API lewat `adapter.ts` (satu arah). `SUBMIT_CLINICAL` di FE juga hanya dari Escalated. |
| 4 Des | Shortcut: keputusan klinis di `cases.clinical` (dikunci trigger setelah submit), belum `clinical_notes` SIGNED/addendum. |
| 6 Des | Peta = Leaflet + tile OpenStreetMap publik (tetap OSM untuk produksi, URL via `VITE_MAP_TILE_URL`); posisi ke pihak ketiga diterima sementara; ambang akurasi rendah 100 m. Tanpa geocoding/IP lookup. |
| 6 Des | Satu branch be+fe per fitur (keputusan user, untuk test/deploy mudah). |
| 6 Des | Ambang jarak lokasi kasus vs kapal dari env `GEO_MISMATCH_KM`; hanya penanda, tidak memblokir. |
| 7 Des | Dev server lewat HTTPS (Caddy + sslip.io); nginx tetap di image (SPA, proxy, header). Port DB tidak pernah dibuka; akses lewat `deploy/psql.sh` / SSH tunnel. |
| 7 Des | Tidak ada endpoint `/counts` terpisah: `total`/`counts` di `PageMeta` halaman pertama, untuk cases dan reports. |
| 7 Des | Export/import master: per menu, `.xlsx`, Admin saja, template dari aplikasi, user baru password default lalu wajib ganti sendiri, tanpa persetujuan kedua. Laporan hanya export. |
| 9 Des | Stack PR lama selesai (merged ke `main`); branch fitur baru dari `main`, PR ke `main`, merge commit. |
| 9 Des | Perekaman vital: kode Inggris (`RUNNING`/`COMPLETED`/`STOPPED`); Alarm Center boleh lihat riwayat assessment lengkap; encounter + pasien sementara dibuat saat sesi monitor pertama, API berbasis kasus; Riwayat fase 1 dari sumber yang ada (RME terstruktur menyusul). |
| 9 Des | Alarm Center boleh mulai rekam kapan saja (riwayat ada sebelum dokter menerima); dokter baru boleh rekam setelah `ACCEPTED`/`IN_CONSULTATION`. |
| 9 Des | Footer disclaimer = baris tetap di bawah layar (shell setinggi jendela, konten yang di-scroll), tidak menutupi bar simpan Site Medic. |
| 10 Des | Data perangkat lewat Ingest Gateway terpisah (stack Docker sendiri: Nginx TLS + ingest), tanpa instalasi di kapal; kapal kirim langsung via internet dengan TLS, VPN tidak wajib. Device dikenali dari header pesan; `devices.ip_address` (IP publik) tetap sebagai pengecekan (beda IP: ditahan `HELD_UNKNOWN_DEVICE`) dan cadangan identitas bila header tanpa serial, dicek worker. `docs/INGEST_GATEWAY.md`. |
| 10 Des | Gateway tanpa DB: pesan mentah dikirim ke API `POST /v1/ingest/raw` (API key gateway), API menyimpan ke `ingest_events`, ACK `AA` setelah API 2xx. Role `ingest_writer` dan network ke DB dihapus. |
| 10 Des | Kode gateway di folder `medevac-gateway/` (project + image sendiri); migrasi `ingest_events` dan worker tetap di `medevac-backend`. |
| 11 Des | Spec Gateway Contec (`docs/specs/GATEWAY_CONTEC.md`) menggantikan desain 10 Des: MLLP tanpa enkripsi + firewall IP kapal, gateway cek IP + MSH-4 dan menyimpan antrean lokal, parsing di gateway. Penyimpangan disepakati: kode status Inggris, `BP_SYS/BP_DIA`, dedup per monitor, registry tanpa salinan kapal/zona waktu, path berbasis kasus. |
| 11 Des | Pembaruan layar vital lewat SSE (PostgreSQL `LISTEN/NOTIFY`, tanpa broker baru); event tanpa data, layar memuat ulang lewat endpoint yang diaudit; polling tetap sebagai cadangan. Pratinjau monitor yang belum dikonfirmasi hanya untuk Site Medic. |
| 10 Des | Auth device = mTLS di Nginx (D-11); sampai vendor konfirmasi, auth menyusul dengan kontrol pengganti (firewall IP kapal, device + IP terdaftar, data masuk RME hanya saat sesi terkonfirmasi + perekaman berjalan). |

## Hutang / belum

- Perekaman vital: Riwayat belum memuat catatan klinis DRAFT/SIGNED (RA-05) karena `clinical_notes` belum dipakai; `observations` tanpa agregasi per menit (maks 5000 titik); Riwayat tanpa paging; kiriman monitor tak dikenal tersimpan di antrean gateway + Log kiriman monitor, tapi belum bisa diproses ulang dari UI; satu API key untuk semua gateway dan simulator (ADM-13); konfigurasi durasi/interval dari env, belum layar PJ Klinik.
- Halaman Site Medic: axe `color-contrast` pada badge P2 (`bg-p2`), temuan lama; juga `landmark-unique` (dua section berlabel sama) di Site Medic dan Alarm Center.
- Gateway: arsip pesan mentah di SQLite gateway belum dipangkas (retensi = pertanyaan terbuka 8); `measure_code_map` masih kode LOINC contoh (`TODO(VENDOR)`); SSE satu koneksi PostgreSQL per stream terbuka (cukup puluhan penonton).
- Dokumen VR-16: ERD Rancangan Teknis dan mockup belum diperbarui untuk `monitor_sessions`/`vital_recordings`.
- Audit Trail kolom IP/Device belum diisi (P1.06).
- Reports: SLA Report + rata-rata waktu per tahap butuh timestamp per tahap (P1.05); export `.xlsx` (P1.16).
- Alarm Center masih filter/sort antrean di browser dari halaman yang termuat; pindahkan ke server (`group`/`status`/`q` + `meta.counts`) seperti My cases bila antrean > 50.
- Branch campuran be + fe; pecah ke `be/…` dan `fe/…` saat buka PR bila tetap diminta (CLAUDE.md alur kerja).
- `.env` lama boleh hapus `MARK_READY_REQUIRES_CONSULTATION_DONE` (sudah diabaikan).
- Tooling: bila `uv` tidak ada di PATH, pakai `medevac-backend/.venv/bin/{pytest,ruff,mypy}`.
