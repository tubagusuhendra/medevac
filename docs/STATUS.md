# STATUS — lanjut dari sini

Satu file ini cukup untuk melanjutkan kerja di mesin lain. Baca dulu, baru buka kode yang disebut di "Langkah berikutnya".
Terakhir diperbarui: 4 Des 2026, branch `feat/design-handoff`.

## Cara baca dokumen (urutan)

1. File ini.
2. `docs/design/HANDOFF_FRONTEND.md` §4–§9: spec kerja aktif (domain, aksi A1–A17, layar, urutan langkah, default konflik).
3. `docs/TECHNICAL.md` §5–§7: kode status, transisi, endpoint yang **sudah dibangun**.
4. `docs/REQUIREMENTS.md` §0.1 dan §15: aturan web (source of truth). Bagian bertanda **DIGANTI** hanya riwayat.
5. Perilaku UI: `docs/design/prototype/prototype-logic.js` + https://case-medic-flow.vercel.app.

## Setup di laptop baru

1. `git fetch && git checkout feat/design-handoff`.
2. `medevac-backend/.env` dari `.env.example` (isi DB, `TEST_DATABASE_URL`, `SEED_USER_PASSWORD`); buat key JWT sesuai komentar di `.env.example`. `.env` dan `.secrets/` tidak di-commit.
3. PostgreSQL 16 lokal, dua DB (dev + test). `make migrate && make seed` (opsional `make seed-cases`).
4. `cd medevac-frontend && npm ci`.
5. Cek: `make lint && make test` harus hijau (terakhir: backend 239, frontend 120).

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

## Langkah berikutnya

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

## Hutang / belum

- Audit Trail kolom IP/Device belum diisi.
- Reports: SLA Report + rata-rata waktu per tahap butuh timestamp per tahap; Export CSV `TODO`.
- Branch campuran be + fe; pecah ke `be/…` dan `fe/…` saat buka PR (CLAUDE.md alur kerja).
- `.env` lama boleh hapus `MARK_READY_REQUIRES_CONSULTATION_DONE` (sudah diabaikan).
- Tooling: bila `uv` tidak ada di PATH, pakai `medevac-backend/.venv/bin/{pytest,ruff,mypy}`.
