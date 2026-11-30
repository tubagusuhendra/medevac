# CLAUDE.md — Medevac (MEDSA Kapal Pertamina)

File ini dibaca otomatis oleh Claude Code di setiap sesi. Isinya aturan kerja dan status terkini.
Detail desain ada di `docs/TECHNICAL.md`. Baca keduanya sebelum mengubah kode.

## Dokumen dan skills (baca sebelum kerja)

Dokumen:
- `docs/TECHNICAL.md` — desain teknis, ERD, state machine, keputusan terbuka. Wajib dibaca bagian terkait tiket.
- `docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md` — rancangan teknis sumber: alur kerja, ERD, state machine, SLA, alur pendukung.
- `docs/schema/*.png` — diagram ERD (`erd1`–`erd3`), state machine (`sm-*`), alur kerja kasus.
- `docs/mockup-medsa/*.html` — mockup layar (AntreanRME, DetailKasus, Assessment, LaporCepat, SerahTerima, DashboardSLA, PetaArmada). Acuan UI frontend.

Skills ada di `.claude/skills/<nama>/SKILL.md` (`fastapi` symlink ke `.agents/skills/`, terkunci di `skills-lock.json`).
Baca `SKILL.md` yang cocok **sebelum** mengerjakan tugas terkait:

| Tugas | Skill |
| --- | --- |
| Router, schema Pydantic, dependency FastAPI | `fastapi` |
| Tiket/fitur baru tanpa spec | `spec-driven-development` |
| Perubahan menyentuh >1 file | `incremental-implementation` |
| Pakai API library/framework | `source-driven-development` |
| Commit, branch, konflik | `git-workflow-and-versioning` |
| Layar/komponen UI baru | `frontend-design` |
| Ada regresi/target performa | `performance-optimization` |
| Semua perubahan kode (diff sekecil mungkin) | `ponytail` |
| Awal sesi: cara menemukan skill | `using-superpowers` |

Bila aturan skill bertentangan dengan file ini, **CLAUDE.md menang**.

## Ringkasan proyek

Sistem koordinasi kasus medis darurat dari kapal + rekam medis elektronik (RME) + pelacakan kapal.
Berbasis kasus: data pasien hanya ada bila ada laporan sakit/cedera. Sistem **tidak pernah** mengambil
keputusan medis atau menyetujui medevac secara otomatis; sistem hanya mencatat siapa, kapan, dan apa.

- Sprint saat ini: 30 Nov – 11 Des 2026, 1 engineer fullstack.
- Target sprint: Fondasi + alur demo Tahap 1 (P0.01–P0.04).
- Spec sprint: https://claude.ai/artifact/Urr1uMmthJjk1dCWThmG63

## Struktur repo

```
medevac/
├── medevac-backend/    # FastAPI, SQLAlchemy 2 (sync), Alembic, PostgreSQL 16
├── medevac-frontend/   # Vite + React + TypeScript, TanStack Query
├── Makefile
├── docs/
│   ├── TECHNICAL.md
│   └── mockup-medsa/   # mockup HTML layar
├── .claude/skills/     # skills proyek
└── CLAUDE.md
```

## Perintah

```bash
make up            # jalankan backend lokal (uvicorn --reload); PostgreSQL lokal harus sudah jalan
make migrate       # alembic upgrade head
make seed          # data sintetis
make test          # pytest backend + vitest frontend
make lint          # ruff + mypy + eslint + tsc --noEmit
make gen-client    # generate client TS dari OpenAPI backend
```

Backend saja: `cd medevac-backend && uv run pytest`, `uv run ruff check .`, `uv run mypy app`.
Frontend saja: `cd medevac-frontend && npm run dev`, `npm run test`, `npm run lint`.

## Aturan wajib (jangan dilanggar)

### Keamanan dan akses
1. Hak akses **selalu dicek di backend**: role + cakupan kapal (`user_role_scopes`) + penugasan kasus.
   Jangan pernah memakai claim `role` di JWT untuk keputusan akses; claim itu hanya untuk menu FE.
2. Filter cakupan juga berlaku di list, pencarian, dan ekspor (di repository), bukan hanya endpoint detail.
3. Admin Sistem tidak boleh membaca isi RME. Viewer Pertamina tidak boleh melihat identitas pasien.
4. Token tidak pernah disimpan di `localStorage`/`sessionStorage`. Access token di memori, refresh token di cookie httpOnly.
5. Jangan menulis data pasien, isi klinis, password, atau token ke log.
6. Jangan commit secret, private key, atau `.env`.

### Data dan transaksi
7. Setiap aksi status melewati service + state machine dalam **satu transaksi**:
   lock baris (`SELECT … FOR UPDATE`) → validasi state machine → update → tulis event → audit → outbox → commit.
8. Tabel event (`case_events`, `audit_events`, `medevac_events`, dll.) **append-only**. Tidak ada UPDATE/DELETE.
9. Waktu kejadian (`event_at`) selalu terpisah dari waktu input (`entered_at`). Semua waktu `timestamptz` UTC.
10. Catatan klinis `SIGNED` tidak boleh diubah; koreksi lewat addendum dengan `addendum_reason`.
11. Constraint bisnis penting harus ada di database (unique, exclusion, trigger), bukan hanya di kode.
12. Perubahan skema **hanya** lewat migrasi Alembic baru. Jangan edit migrasi yang sudah di-merge.
13. Hanya data sintetis di dev/staging.

### API
14. Semua endpoint JSON membalas amplop `ApiResponse` (`success`, `request_id`, `data`, `meta`, `error`).
    Kecualian: `/health`, `/.well-known/jwks.json`, unduhan file.
15. HTTP status tetap bermakna: 401 belum login, 403 role/scope salah, 404, 409 konflik, 422 validasi/transisi/prasyarat.
16. Error domain memakai `AppError` dengan `code` UPPER_SNAKE yang stabil. Jangan raise `HTTPException` dengan string bebas di service.
17. Endpoint baru wajib punya `response_model`, contoh di OpenAPI, dan test otorisasi.
18. Setelah mengubah schema API, jalankan `make gen-client` dan commit hasilnya.

## Konvensi kode

Umum: kode sederhana dan mudah dibaca, perubahan sekecil mungkin yang menyelesaikan masalah,
ikuti konvensi yang sudah ada, jangan refactor kode yang tidak terkait, ukur dulu sebelum optimasi.

Backend (Python):
- Lapisan: `api` (router, schema, validasi) → `services` (transaksi, state machine) → `repositories` (query). Router tidak berisi logika bisnis.
- Schema Pydantic: `XxxIn` untuk input, `XxxOut` untuk output. Jangan kembalikan model ORM langsung.
- Type hint penuh, lolos `mypy`. Format dan lint dengan `ruff`.
- Dependency injection lewat `Depends`. Session DB satu per request.
- Nama tabel/kolom snake_case bahasa Inggris sesuai ERD; label UI dan pesan error bahasa Indonesia.

Frontend (TypeScript):
- Kode per fitur di `src/features/<fitur>/` (api hooks, komponen, halaman).
- Panggil API hanya lewat client ter-generate di `src/api/`. Jangan `fetch` manual.
- Server state di TanStack Query; jangan duplikasi ke state global.
- Form dengan React Hook Form + zod; form klinis dirender dari JSON Schema (RJSF).
- Tampilkan `request_id` pada toast error.

## Alur kerja per tiket

1. Baca tiket (ID backlog P0.xx) dan bagian terkait di `docs/TECHNICAL.md`, plus skill relevan (lihat tabel di atas).
2. Tulis/ubah migrasi bila perlu → model → repository → service → router → test.
3. Frontend: `make gen-client` → hook → komponen.
4. Jalankan `make lint` dan `make test` sampai hijau.
5. Commit kecil, pesan format Conventional Commits, sebut ID backlog: `feat(cases): claim case with 409 on conflict [P0.02]`.
6. Perbarui bagian **Status** dan **Log keputusan** di bawah bila ada perubahan.

### Definisi selesai
- [ ] Demo merujuk ID backlog
- [ ] Test mencakup skenario UAT terkait, CI hijau
- [ ] Endpoint ada di OpenAPI dengan contoh
- [ ] Aksi menulis event + audit, `event_at` terpisah dari `entered_at`
- [ ] Tidak ada data pasien nyata di bukti uji maupun log

## Bila ragu

- Keputusan SOP/klinis yang belum ada (lihat `docs/TECHNICAL.md` → Keputusan terbuka): pakai default yang bisa dikonfigurasi, beri `# TODO(SOP): …`, jangan mengarang aturan medis.
- Jangan mengarang API library, flag, atau versi. Cek dokumentasi atau kode yang ada dulu.
- Bila informasi penting kurang, tanyakan; jangan menebak.

## Status (perbarui setiap akhir hari)

| Hari | Target | Status |
| --- | --- | --- |
| D1 Sen 30 Nov | Repo, skeleton backend (request_id, ApiResponse, error handler), CI | Selesai (BE saja; target `migrate`/`seed`/`gen-client` menyusul D2/D4) |
| D2 Sel 1 Des | Alembic 001–003, constraint/trigger, seed | Selesai (+004 medevac; test constraint di `tests/db` ke `medevac_test`) |
| D3 Rab 2 Des | Auth JWT lengkap + otorisasi + audit | Belum mulai |
| D4 Kam 3 Des | Skeleton frontend, login, pilih konteks, refresh | Belum mulai |
| D5 Jum 4 Des | API intake + kasus + aksi | Belum mulai |
| D6 Sen 7 Des | Layar 1 antrean — **Gate 1** | Belum mulai |
| D7 Sel 8 Des | API pasien, vital, form template, penugasan dokter | Belum mulai |
| D8 Rab 9 Des | API catatan, sign, addendum, instruksi, ack | Belum mulai |
| D9 Kam 10 Des | Layar 2 + 3 (Site Medic) | Belum mulai |
| D10 Jum 11 Des | Layar 4 dokter, staging — **Gate 2: demo** | Belum mulai |

Urutan potong bila slip: UI addendum → UI REASSIGN → polish mobile. Test otorisasi dan CLAIM tidak boleh dipotong.

## Log keputusan

| Tanggal | Keputusan |
| --- | --- |
| 2026-11-30 | Monorepo `medevac/` dengan `medevac-backend/` dan `medevac-frontend/` |
| 2026-11-30 | Auth: JWT internal RS256 (bukan Keycloak) |
| 2026-11-30 | Semua response memakai amplop generik dengan `request_id` |
| 2026-11-30 | SQLAlchemy 2 sync + psycopg 3 (bukan async) |
| 2026-11-30 | Dev pakai PostgreSQL lokal (tanpa Docker); semua config dari `medevac-backend/.env` (template `.env.example`), tanpa default di kode |
| 2026-12-01 | Kode status/enum di DB & API bahasa Inggris (mis. `REJECTED`), label UI bahasa Indonesia; pemetaan di `docs/TECHNICAL.md` §5 |
| 2026-12-01 | Test integrasi memakai DB terpisah `TEST_DATABASE_URL` (di-reset tiap run), tidak pernah DB dev |
| 2026-11-30 | Tim 1 orang; layar RME, simulator GPS, Lapor Cepat offline ke sprint berikutnya |
