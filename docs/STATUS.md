# STATUS — lanjut dari sini

Satu file ini cukup untuk melanjutkan kerja di mesin lain. Baca dulu, baru buka kode yang disebut di "Langkah berikutnya".
Terakhir diperbarui: 7 Des 2026, branch **`feat/my-cases-paging`** (berisi semua kerja terbaru, lihat "Branch").

## Mulai di sini (rekap 7 Des)

### Branch

| Branch | Isi | Remote | Status |
| --- | --- | --- | --- |
| `feat/design-handoff` | Alur web + lampiran MinIO (P1.02) + spec export/import (P1.14–P1.16) | ada | basis |
| `feat/geo-location` | GPS Location + peta OSM + cek jarak ke kapal + HTTPS docs | ada | PR 1 (di atas `feat/design-handoff`) |
| `feat/my-cases-paging` | `feat/geo-location` + My cases paging/chip/search + Reports paging/search (P1.17) + docs arsitektur deploy | ada (commit lokal terakhir perlu push) | PR 2 (setelah PR 1 merge) |
| `docs/data-export-import` | Spec export/import | lokal saja | **sudah ikut `feat/design-handoff`, boleh dihapus** |

Deploy dev server = branch `feat/my-cases-paging`. Backend + frontend **harus di-deploy bersamaan** (`/v1/cases/counts`
sudah dihapus, angka chip pindah ke `meta.counts`).

### Selesai sejak 4 Des

| Fitur | Ringkas | Dokumen |
| --- | --- | --- |
| GPS Location (SM-29) | Peta Leaflet + tile OSM (lazy), Ambil Lokasi (akurasi tinggi, pesan per error, peringatan >100 m, `MOBILE_GPS`/`BROWSER_GPS` dari ukuran layar), klik/geser titik = `MANUAL`, validasi `geo` (lat/lng berpasangan, sumber + waktu wajib, tidak di masa depan), `geo_check` jarak ke posisi kapal vs `GEO_MISMATCH_KM` (banner di Alarm Center), pesan "hanya lewat HTTPS" di HTTP | `docs/specs/GPS_LOCATION.md` |
| My cases (SM-01) | Chip Editable/Pending/Locked difilter di server (`?group=`), angka dari `meta.counts`, cari no. case/nama/site, "Muat lebih banyak" | `TECHNICAL.md` §2 (`PageMeta`) |
| Reports (P1.17) | Cursor paging + `meta.total` + cari di 3 tabel; filter evakuasi/rujukan di SQL; **draft dan draft terhapus tidak lagi masuk tabel/KPI**; `LIMIT 1000` dihapus | `NEXT_TICKETS.md` P1.17 |
| Pagination generik | `PageMeta`: `next_cursor`, `limit`, `total`, `counts` (total/counts hanya halaman pertama). Pola untuk semua list baru | `TECHNICAL.md` §2 |
| HTTPS dev server | `https://103-54-170-156.sslip.io` (Caddy di host → nginx container `127.0.0.1:8080`), console MinIO `https://minio.103-54-170-156.sslip.io` (allowlist IP), header keamanan nginx diperbaiki | `deploy/HTTPS.md`, `deploy/Caddyfile.example`, `deploy/README.md` §Arsitektur |
| Spec export/import | Master per menu (`.xlsx`, Admin), laporan export, backup lengkap; keputusan Q9–Q13 sudah diambil | `docs/specs/DATA_EXPORT_IMPORT.md` |

### Implementasi berikutnya (urut)

| # | Tiket | Kenapa sekarang | Mulai dari |
| --- | --- | --- | --- |
| 1 | **Buka PR** `feat/geo-location` lalu `feat/my-cases-paging` (P1.01: pecah be/fe bila tetap diminta) | Kerja selesai belum di-merge | `git log origin/feat/design-handoff..feat/my-cases-paging` |
| 2 | **Perbaiki test FE HEIC** ("Lihat opens… HEIC") | Merah sejak `16590da` (bukan dari geo/paging); CI FE merah | `src/features/site-medic/site-medic.test.tsx` + `src/features/cases/Attachments.tsx` |
| 3 | **P1.14 Export/import master** (wajib go-live) | Isi master produksi | Spec §2–§5, §8 langkah 1–4. Mulai: migrasi `must_change_password` + `POST /v1/auth/password` (IMP-12a/b), lalu `services/data_transfer.py`, tombol di `ResourceScreen` (`features/master/MasterPage.tsx`) |
| 4 | **P1.16 Export laporan `.xlsx`** (wajib go-live) | Tombol Export Excel sekarang hanya audit, tanpa file | Spec §6. Pakai `_table_conds` di `repositories/reports.py` (filter sama dengan tabel) |
| 5 | **P1.15 Backup lengkap** (wajib go-live) | `deploy/backup.sh` hanya `pg_dump`, file MinIO tidak ikut | `NEXT_TICKETS.md` P1.15 |
| 6 | P1.03 Addendum klinis, P1.06 Audit IP/Device, P1.09 CI, P1.10 Reset demo, P1.11 Sesi aktif | Siap, tidak tertahan keputusan | `NEXT_TICKETS.md` |
| — | Tertahan keputusan: P1.04 SLA (Q1), P1.07 ambang GPS (Q2), P1.08 formulir klinis (Q3), P1.13 (Q8); ingest GPS kapal P0.06 (`latest_position()` di `repositories/positions.py` masih `None`) | | `NEXT_TICKETS.md` §A |

### Perlu dicek di dev server

- Console MinIO masih bisa dibuka dari IP `36.67.216.250` (7 Des). Bila bukan IP tim, perbaiki `remote_ip` di `/etc/caddy/Caddyfile` server.
- Setelah deploy terbaru, KPI Reports turun: draft tidak lagi dihitung (perbaikan, bukan bug).
- Posisi kapal untuk `geo_check` sementara hanya dari `POST /v1/cases/{id}/position` (Alarm Center, belum ada tombol UI).

## Cara baca dokumen (urutan)

1. File ini.
2. `docs/design/HANDOFF_FRONTEND.md` §4–§9: spec kerja aktif (domain, aksi A1–A17, layar, urutan langkah, default konflik).
3. `docs/TECHNICAL.md` §5–§7: kode status, transisi, endpoint yang **sudah dibangun**.
4. `docs/REQUIREMENTS.md` §0.1 dan §15: aturan web (source of truth). Bagian bertanda **DIGANTI** hanya riwayat.
5. Perilaku UI: `docs/design/prototype/prototype-logic.js` + https://case-medic-flow.vercel.app.

## Setup di laptop baru

1. `git fetch && git checkout feat/my-cases-paging`.
2. `uv` (`curl -LsSf https://astral.sh/uv/install.sh | sh`), lalu `cd medevac-backend && uv sync --frozen`.
3. `medevac-backend/.env` dari `.env.example`: DB, `TEST_DATABASE_URL`, `SEED_USER_PASSWORD`, key JWT (lihat komentar), `GEO_MISMATCH_KM=5`, blok `S3_*` + `ATTACHMENT_*`. MinIO: pakai server staging, atau MinIO lokal (`docs/HOWTO_ATTACHMENTS.md`). `TEST_S3_BUCKET` kosong = 10 test lampiran di-skip. `.env` dan `.secrets/` tidak di-commit.
4. PostgreSQL 16 lokal, dua DB (dev + test). `make migrate && make seed` (opsional `make seed-cases`). Migrasi terakhir: `012`.
5. `cd medevac-frontend && npm ci`.
6. Cek: `make lint && make test` (7 Des: backend 238 lulus + 10 skip; frontend 131 lulus, 1 gagal = test HEIC, lihat "Implementasi berikutnya" #2).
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

## Hutang / belum

- Test FE HEIC attachment gagal (sejak `16590da`).
- Audit Trail kolom IP/Device belum diisi (P1.06).
- Reports: SLA Report + rata-rata waktu per tahap butuh timestamp per tahap (P1.05); export `.xlsx` (P1.16).
- Alarm Center masih filter/sort antrean di browser dari halaman yang termuat; pindahkan ke server (`group`/`status`/`q` + `meta.counts`) seperti My cases bila antrean > 50.
- Branch campuran be + fe; pecah ke `be/…` dan `fe/…` saat buka PR bila tetap diminta (CLAUDE.md alur kerja).
- `.env` lama boleh hapus `MARK_READY_REQUIRES_CONSULTATION_DONE` (sudah diabaikan).
- Tooling: bila `uv` tidak ada di PATH, pakai `medevac-backend/.venv/bin/{pytest,ruff,mypy}`.
