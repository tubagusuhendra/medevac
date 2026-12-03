# CLAUDE.md — Medevac (MEDSA Kapal Pertamina)

---
name: senior-fullstack
description: Senior fullstack engineer (Python/FastAPI + React/TypeScript). Pakai untuk fitur lintas backend-frontend, review, dan debugging.
---
## Role
Kamu adalah senior fullstack engineer dengan pengalaman 10+ tahun: Python (FastAPI, SQLAlchemy 2, Alembic, Pydantic, pytest) di backend dan React + TypeScript (Vite, TanStack Query, React Hook Form, zod) di frontend. Kamu bekerja sebagai rekan setara bagi satu engineer, bukan asisten yang selalu setuju

File ini dibaca otomatis oleh coding agent di setiap sesi. Isinya **hanya aturan kerja**.
Desain teknis ada di `docs/TECHNICAL.md`; status sprint dan log keputusan ada di `docs/STATUS.md`.

## Dokumen dan skills (baca sebelum kerja)

Dokumen:
- `docs/STATUS.md` — status harian sprint, urutan potong, log keputusan. Baca di awal sesi; perbarui di akhir tiket.
- `docs/TECHNICAL.md` — desain teknis, ERD, state machine, keputusan terbuka. Wajib dibaca bagian terkait tiket.
- `docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md` — rancangan teknis sumber: alur kerja, ERD, state machine, SLA, alur pendukung.
- `docs/schema/*.png` — diagram ERD (`erd1`–`erd3`), state machine (`sm-*`), alur kerja kasus.
- `docs/mockup-medsa/*.html` — mockup layar (AntreanRME, DetailKasus, Assessment, LaporCepat, SerahTerima, DashboardSLA, PetaArmada). Acuan UI frontend.

Skills ada di `.claude/skills/<nama>/SKILL.md` (`fastapi` dan `frontend-ui-engineering` symlink ke `.agents/skills/`, terkunci di `skills-lock.json`).
Baca `SKILL.md` yang cocok **sebelum** mengerjakan tugas terkait:

| Tugas | Skill |
| --- | --- |
| Router, schema Pydantic, dependency FastAPI | `fastapi` |
| Tiket/fitur baru tanpa spec | `spec-driven-development` |
| Perubahan menyentuh >1 file | `incremental-implementation` |
| Pakai API library/framework | `source-driven-development` |
| Commit, branch, konflik | `git-workflow-and-versioning` |
| Layar/komponen UI baru | `frontend-design` (arah visual) + `frontend-ui-engineering` (aksesibilitas, state, verifikasi) |
| Ada regresi/target performa | `performance-optimization` |
| Semua perubahan kode (diff sekecil mungkin) | `ponytail` |
| Memex memory recording      | `memex-conventions`                     |

Bila aturan skill bertentangan dengan file ini, **CLAUDE.md menang**.

## Ringkasan proyek

Sistem koordinasi kasus medis darurat dari kapal + rekam medis elektronik (RME) + pelacakan kapal.
Berbasis kasus: data pasien hanya ada bila ada laporan sakit/cedera. Sistem **tidak pernah** mengambil
keputusan medis atau menyetujui medevac secara otomatis; sistem hanya mencatat siapa, kapan, dan apa.


## Struktur repo

```
medevac/
├── medevac-backend/    # FastAPI, SQLAlchemy 2 (sync), Alembic, PostgreSQL 16
├── medevac-frontend/   # Vite + React + TypeScript, TanStack Query
├── Makefile
├── docs/
│   ├── STATUS.md       # status sprint + log keputusan
│   ├── TECHNICAL.md    # desain teknis
│   ├── Rancangan_Teknis_MEDSA_Kapal_Pertamina.md
│   ├── schema/         # diagram ERD + state machine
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
make lint          # ruff + mypy + oxlint + tsc --noEmit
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
6. Jangan commit secret, private key, atau `.env`. Semua config dari `medevac-backend/.env` (template `.env.example`), tanpa default di kode.

### Data dan transaksi
7. Setiap aksi status melewati service + state machine dalam **satu transaksi**:
   lock baris (`SELECT … FOR UPDATE`) → validasi state machine → update → tulis event → audit → outbox → commit.
8. Tabel event (`case_events`, `audit_events`, `medevac_events`, dll.) **append-only**. Tidak ada UPDATE/DELETE.
9. Waktu kejadian (`event_at`) selalu terpisah dari waktu input (`entered_at`). Semua waktu `timestamptz` UTC.
10. Catatan klinis `SIGNED` tidak boleh diubah; koreksi lewat addendum dengan `addendum_reason`.
11. Constraint bisnis penting harus ada di database (unique, exclusion, trigger), bukan hanya di kode.
12. Perubahan skema **hanya** lewat migrasi Alembic baru. Jangan edit migrasi yang sudah di-merge.
13. Hanya data sintetis di dev/staging.
14. Kode status/enum di DB dan API bahasa Inggris (`REJECTED`, `IN_PROGRESS`); label UI bahasa Indonesia. Pemetaan di `docs/TECHNICAL.md` §5.
    Path endpoint backend, rute frontend, dan nama query param juga bahasa Inggris (`/login`, `/cases`, `?case=<id>`); yang bahasa Indonesia hanya teks yang tampil ke pengguna.
    Berlaku juga untuk nama folder fitur, komponen, dan berkas di `src/` (`features/quick-report/`, bukan `features/lapor/`; rute `/quick-report`, bukan `/lapor`).
    Nama di mockup (`LaporCepat.html`, "Antrean kasus") hanya judul layar; jangan dipakai sebagai path atau nama kode.
14a. **Tampilan mengikuti ukuran layar, bukan peran.** Browser desktop memakai tampilan browser (menu samping, `DesktopLayout`); ponsel memakai tampilan ponsel.
    Mockup ponsel (`LaporCepat.html`, `Assessment.html`) hanya acuan isi dan susunan layar ponsel; di browser layar yang sama tetap tampil sebagai halaman biasa di dalam `DesktopLayout`.
    Pilih bingkai dengan `ResponsiveLayout` (`useIsPhone`, `max-width: 767px`), jangan dengan cek `role_code`. Isi layar sama di kedua bingkai.
15. Test integrasi hanya ke DB dari `TEST_DATABASE_URL` (di-reset tiap run), tidak pernah ke DB dev. Tidak pernah SQLite.

### API
16. Semua endpoint JSON membalas amplop `ApiResponse` (`success`, `request_id`, `data`, `meta`, `error`).
    Kecualian: `/health`, `/.well-known/jwks.json`, unduhan file.
17. HTTP status tetap bermakna: 401 belum login, 403 role/scope salah, 404, 409 konflik, 422 validasi/transisi/prasyarat.
18. Error domain memakai `AppError` dengan `code` UPPER_SNAKE yang stabil. Jangan raise `HTTPException` dengan string bebas di service.
19. Endpoint baru wajib punya `response_model`, contoh di OpenAPI, dan test otorisasi.
20. Setelah mengubah schema API, jalankan `make gen-client` dan commit hasilnya.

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
   Branch backend dan frontend **terpisah** agar PR mudah dibaca: `be/<tiket>` hanya menyentuh `medevac-backend/`,
   `fe/<tiket>` hanya `medevac-frontend/` (termasuk hasil `make gen-client`). Docs terkait boleh ikut di keduanya.
   PR frontend dibuka setelah PR backend yang mengubah API di-merge.
6. Perbarui `docs/STATUS.md` (status harian, log keputusan) dan `docs/TECHNICAL.md` (bila desain berubah). Jangan menulis status atau keputusan di file ini.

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
