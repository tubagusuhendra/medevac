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
5. Cek: `make lint && make test` harus hijau (terakhir: backend 204, frontend 157).

## Progres HANDOFF §8

| # | Langkah | Status | Commit |
| --- | --- | --- | --- |
| 1 | Tokens + komponen dasar (AppShell, Badges, Stepper, CaseHeader, SlaChips, KvCard, FormGrid, DataTable, DeviceTodo) | Selesai | `e0a9705` |
| 2 | `features/cases/domain.ts` + 46 unit test | Selesai | `4da30e3` |
| 3 | Backend: migrasi `010`, aksi A1–A17, work log, audit, test | Selesai | `d2e460a` |
| 4 | `make gen-client` + hooks TanStack Query + selaraskan FE ke kode API | **Berikutnya** | |
| 5 | Site Medic page (§6.2) | Belum | |
| 6 | Alarm Center page (§6.3, 10 tab) | Belum | |
| 7 | Doctor page (§6.4) | Belum | |
| 8 | Roles, Reports, Admin, Monitor (+ endpoint `/v1/reports/*`) | Belum | |
| 9 | E2E Playwright alur penuh | Belum | |

## Langkah berikutnya (4) — rinci

1. `make gen-client` → `medevac-frontend/src/api/schema.d.ts` + `openapi.json` berubah.
2. `features/cases/domain.ts` memakai label web (`'New'`, `'P1'`, `'Kritis'`, `'Belum Dimulai'`). Ganti tipe ke kode API (`NEW`, `P1`, `CRITICAL`, `NOT_STARTED`, workflow `ASSESSMENT` …) dan pindahkan label Indonesia/web ke `labels.ts`. Sesuaikan `SUBMIT_CLINICAL` hanya dari `ESCALATED` (keputusan backend).
3. Hooks di `features/cases/api.ts`: `useCases`, `useCase`, `useCaseAction`, `useUpdateCase`, `useCreateDraft`, `useDeleteDraft`, `useWorkLogs`, `useAddWorkLog`, `useCaseAudit`, `useCaseEvents`. Mutasi → invalidate `['case', id]` + `['cases']`.
   Hasil uji coba 4 Des (dibatalkan agar branch tetap hijau): setelah gen-client, `tsc` gagal dengan 19 error di 6 file: `cases/labels.ts` (1, map status lama), `api.ts` (2, `priority_code` string → `P1..P4`), `CallForm.tsx` (1), `CaseActions.tsx` (5, `MARK_READY`/`CHANGE_PRIORITY`/`priority_code`), `QueuePage.tsx` (5, filter status lama), `QueueTable.tsx` (5, perbandingan status lama). Perbaiki semuanya dalam commit yang sama dengan gen-client.
4. File FE yang masih memakai kode lama (`NEW_REPORT`, `AWAITING_PIC`, `READY_TO_CLOSE`, `MARK_READY`, `follow_up`, RED/YELLOW/GREEN) — perbaiki atau hapus bila layarnya diganti di langkah 5–6: `cases/{labels.ts, api.ts, QueuePage, QueueTable, CaseActions, CaseDetail, CaseDetailPage, CallForm, DoctorCard}` + test `queue/detail/paging` dan `doctor/doctor.test.tsx`. Test FE masih hijau hanya karena API di-mock; di browser layar lama salah sampai ini selesai.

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
| 4 Des | Shortcut: keputusan klinis di `cases.clinical` (dikunci trigger setelah submit), belum `clinical_notes` SIGNED/addendum. |

## Hutang / belum

- Audit Trail kolom IP/Device belum diisi.
- `/v1/reports/*` belum (langkah 8).
- Branch campuran be + fe; pecah ke `be/…` dan `fe/…` saat buka PR (CLAUDE.md alur kerja).
- `.env` lama boleh hapus `MARK_READY_REQUIRES_CONSULTATION_DONE` (sudah diabaikan).
- Tooling: bila `uv` tidak ada di PATH, pakai `medevac-backend/.venv/bin/{pytest,ruff,mypy}`.
