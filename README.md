# Medevac — MEDSA Kapal Pertamina

Koordinasi kasus medis darurat dari kapal, rekam medis elektronik (RME), dan pelacakan kapal.
Data di dev/staging **hanya sintetis**.

| Dokumen | Isi |
| --- | --- |
| [`CLAUDE.md`](CLAUDE.md) | Aturan kerja (untuk coding agent dan engineer) |
| [`docs/STATUS.md`](docs/STATUS.md) | Status sprint dan log keputusan |
| [`docs/TECHNICAL.md`](docs/TECHNICAL.md) | Desain teknis: arsitektur, API, kode status, env |
| [`docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md`](docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md) | Rancangan sumber: alur kerja, ERD, state machine |

## Prasyarat

- Python 3.12 dan [uv](https://docs.astral.sh/uv/getting-started/installation/)
  (`curl -LsSf https://astral.sh/uv/install.sh | sh`)
- PostgreSQL 16 lokal dengan ekstensi `btree_gist` (paket `postgresql-contrib`)
- `make`

## Setup pertama kali

1. Buat role dan dua database (dev dan test). Jalankan sebagai superuser Postgres, ganti `<password>`:

   ```bash
   sudo -u postgres psql -c "CREATE ROLE medevac LOGIN PASSWORD '<password>' CREATEDB"
   sudo -u postgres psql -c "CREATE DATABASE medevac OWNER medevac"
   sudo -u postgres psql -c "CREATE DATABASE medevac_test OWNER medevac"
   sudo -u postgres psql -d medevac -c "CREATE EXTENSION IF NOT EXISTS btree_gist"
   sudo -u postgres psql -d medevac_test -c "CREATE EXTENSION IF NOT EXISTS btree_gist"
   ```

   Migrasi 001 juga menjalankan `CREATE EXTENSION IF NOT EXISTS btree_gist`; dipasang dulu sebagai
   superuser karena role biasa belum tentu boleh membuat ekstensi.

2. Buat file konfigurasi. Semua config dibaca dari file ini; tidak ada default di kode.

   ```bash
   cp medevac-backend/.env.example medevac-backend/.env
   ```

   Isi setiap `CHANGE_ME` di `medevac-backend/.env`:

   | Variabel | Isi |
   | --- | --- |
   | `DATABASE_URL` | DB dev (`.../medevac`) |
   | `TEST_DATABASE_URL` | DB test (`.../medevac_test`). **Harus beda dari DB dev**: isinya dihapus setiap `make test` |
   | `SEED_USER_PASSWORD` | Password untuk semua user hasil seed |
   | `CORS_ORIGINS` | Origin frontend, format JSON list |
   | `LOG_LEVEL` | `INFO` atau `DEBUG` |

   Jangan commit `.env`.

3. Pasang dependency, migrasi, isi data sintetis:

   ```bash
   cd medevac-backend && uv sync && cd ..
   make migrate
   make seed
   ```

## Menjalankan

```bash
make up    # backend, http://localhost:8000
cd medevac-frontend && cp .env.example .env && npm install && npm run dev   # http://localhost:5173
```

- Cek hidup: `curl localhost:8000/health`
- Dokumentasi API (OpenAPI): http://localhost:8000/docs

User hasil seed (password = `SEED_USER_PASSWORD`):

| Username | Role | Cakupan |
| --- | --- | --- |
| `alarm1`, `alarm2` | Alarm Center | Semua kapal |
| `dokter.utama`, `dokter.cadangan` | Dokter | Semua kapal (jadwal jaga MAIN / BACKUP) |
| `pjklinik` | PJ Klinik | Semua kapal |
| `admin` | Admin Sistem | Semua kapal |
| `viewer` | Viewer Pertamina | Semua kapal |
| `medic1` … `medic5` | Site Medic | Satu kapal (`VSL-001` … `VSL-005`) |

Data kasus untuk antrean (sintetis, lewat service yang sama dengan API):

```bash
cd medevac-backend
uv run python -m seed_cases        # 60 kasus/laporan; angka lain: `-m seed_cases 200` (maks 500)
uv run python -m seed_cases --force  # tambah lagi walau sudah ada kasus
```

Hasilnya campuran status (Menunggu PIC, Dalam penanganan, Siap ditutup, Ditutup) dan beberapa laporan
yang kapalnya belum terkonfirmasi. Untuk mencoba tombol "Muat lebih banyak" pakai lebih dari 50.
Perlu `make seed` dulu (kapal dan user). Mengulang dari nol: lihat "Reset DB dev".

Login lewat frontend di http://localhost:5173/login. User dengan satu cakupan langsung masuk; lebih dari satu cakupan memilih peran dulu.

## Deploy ke server

Docker Compose (PostgreSQL + MinIO + API + nginx) di belakang Caddy (HTTPS): arsitektur dan langkah di
[`deploy/README.md`](deploy/README.md), HTTPS di [`deploy/HTTPS.md`](deploy/HTTPS.md).
Ringkas: `bash deploy/setup.sh`, isi `.env`, `docker compose up -d --build`, lalu pasang Caddy.

## Perintah harian

| Perintah | Fungsi |
| --- | --- |
| `make up` | Jalankan backend dengan auto-reload |
| `make migrate` | `alembic upgrade head` |
| `make seed` | Isi data sintetis; dilewati bila data sudah ada |
| `make test` | pytest (unit + integrasi ke `TEST_DATABASE_URL`) + vitest |
| `make lint` | ruff + format check + mypy + oxlint + tsc |
| `make gen-client` | Regenerasi `medevac-frontend/src/api/schema.d.ts` dari OpenAPI backend; commit hasilnya |
| `make fmt` | Format dan perbaiki lint otomatis |

### Migrasi baru

```bash
cd medevac-backend
uv run alembic revision -m "deskripsi_singkat"   # lalu tulis SQL di upgrade()/downgrade()
uv run alembic upgrade head
uv run alembic downgrade -1 && uv run alembic upgrade head   # pastikan downgrade jalan
```

Jangan mengedit migrasi yang sudah di-merge; buat migrasi baru.

### Reset DB dev

```bash
cd medevac-backend
uv run alembic downgrade base && uv run alembic upgrade head && uv run python -m seed
```

## Troubleshooting

| Gejala | Penyebab / solusi |
| --- | --- |
| `Field required` saat start | Variabel di `.env` belum diisi (termasuk `JWT_*`; buat kunci dev sesuai komentar di `.env.example`) |
| `database "medevac" does not exist` | Langkah setup 1 belum dijalankan |
| `extension "btree_gist" is not available` | Pasang `postgresql-contrib` untuk versi Postgres Anda |
| `TEST_DATABASE_URL points at the dev database` | `TEST_DATABASE_URL` harus ke DB lain (mis. `medevac_test`) |
| Test DB di-skip | `TEST_DATABASE_URL` belum ada di `.env` |
