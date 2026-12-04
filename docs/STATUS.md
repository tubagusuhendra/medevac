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
5. Cek: `make lint && make test` harus hijau (terakhir: backend 204, frontend 174).

## Progres HANDOFF §8

| # | Langkah | Status | Commit |
| --- | --- | --- | --- |
| 1 | Tokens + komponen dasar (AppShell, Badges, Stepper, CaseHeader, SlaChips, KvCard, FormGrid, DataTable, DeviceTodo) | Selesai | `e0a9705` |
| 2 | `features/cases/domain.ts` + 46 unit test | Selesai | `4da30e3` |
| 3 | Backend: migrasi `010`, aksi A1–A17, work log, audit, test | Selesai | `d2e460a` |
| 4 | `make gen-client` + hooks TanStack Query + selaraskan FE ke kode API | Selesai | `a61a33a`, langkah 4b |
| 5 | Site Medic page (§6.2) | Selesai | langkah 5 |
| 6 | Alarm Center page (§6.3, 10 tab) | Selesai | langkah 6 |
| 7 | Doctor page (§6.4) | **Berikutnya** | |
| 8 | Roles, Reports, Admin, Monitor (+ endpoint `/v1/reports/*`) | Belum | |
| 9 | E2E Playwright alur penuh | Belum | |

## Langkah berikutnya (7) — Doctor page

Sudah ada (pakai ulang):
- `features/alarm-center/AlarmCenterPage.tsx`: pola console (antrean kiri + `CaseHeader` dengan SLA + tablist). `slaChips(detail, now)` diekspor.
- `features/alarm-center/tabs.tsx`: `AssessmentView` dan `ClinicalView` (read-only) diekspor untuk dipakai tab Dokter; `TabBody` per tab.
- `WorkLogPanel`, hooks, `adapter.ts`, `domain.ts`.

Kerjakan: route `/doctor?case=` (role DOCTOR; ganti Home `MyCasesPage` + menu). Antrean = `GET /v1/doctors/me/cases` (penugasan dokter; backend tidak memberi `/v1/cases` ke dokter) lalu `useCase(id)` untuk detail; filter Escalated/In Progress. 6 tab §6.4: Patient Summary (+ Escalation context dari `review`), Assessment (`AssessmentView`), Vital Sign & EKG (`DeviceTodo` + snapshot), Telemedicine (`DeviceTodo`), Clinical Decision (form 16 field → `PATCH {clinical}`; Recommend Evacuation/Hospital Referral isi field kosong; Submit = aksi `SUBMIT_CLINICAL`, hanya saat Escalated; read-only setelah submit), Medical Work Log. Layar lama `features/doctor/MyCasesPage` dan aksi ACCEPT/DECLINE penugasan: putuskan dipertahankan atau dihapus (web tidak punya terima/tolak).

Data dev (4 Des): DB dev direset (`alembic downgrade base && upgrade head`, `make seed`, `make seed-cases`). Seed baru: nama site/user/RS gaya web (sintetis), 24 kasus via service mencakup semua status; login `alarm1` (Maya Sari), `medic1` (Budi Hartono, Offshore Platform Alpha), `dokter.utama` (Dr. Andi Pratama). Ikon menu: Site Medic stetoskop, Alarm Center sirene, Laporan masuk telepon, Dokter pulse; grup sidebar Clinical Ops / System (§6.8).

Catatan UI shell (4 Des): footer sidebar = "v0.1 · MEDSA" (§6.8); nama, role, Ganti peran, Keluar pindah ke menu profil kanan atas (`ProfileMenu` di `layouts/AppShell.tsx`). Company = `ref_codes` grup `COMPANY`, dikelola di Master data → Kode operasional (tanpa tabel sendiri, keputusan user).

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
- `/v1/reports/*` belum (langkah 8).
- Branch campuran be + fe; pecah ke `be/…` dan `fe/…` saat buka PR (CLAUDE.md alur kerja).
- `.env` lama boleh hapus `MARK_READY_REQUIRES_CONSULTATION_DONE` (sudah diabaikan).
- Tooling: bila `uv` tidak ada di PATH, pakai `medevac-backend/.venv/bin/{pytest,ruff,mypy}`.
