# Deploy dengan Docker (Ubuntu)

Satu perintah menjalankan PostgreSQL, API, dan nginx (menyajikan frontend dan meneruskan `/v1` ke API).
Browser hanya bicara ke satu alamat, jadi tidak ada CORS dan cookie refresh (`SameSite=Strict`) berjalan normal.

```
Browser ──HTTPS──> reverse proxy (443) ──> nginx container (HTTP_PORT) ──┬─> SPA statis
                                                                         └─> /v1, /health, /.well-known ──> api ──> db
```

## Prasyarat di server

- Ubuntu 22.04/24.04 dengan Docker Engine + plugin Compose v2 (`docker compose version`).
- Domain yang mengarah ke server, bila ingin HTTPS (disarankan; wajib untuk produksi).
- `git`, `openssl`.

## Pemasangan pertama

```bash
git clone https://github.com/tubagusuhendra/medevac.git && cd medevac
bash deploy/setup.sh          # membuat .env (password DB acak) dan kunci JWT
nano .env                     # isi PUBLIC_URL dan COOKIE_SECURE (lihat di bawah)
docker compose up -d --build  # build, migrasi database, lalu start
docker compose ps             # semua service harus Up/healthy
```

Isi `.env` yang harus Anda ubah:

| Variabel | Isi |
| --- | --- |
| `PUBLIC_URL` | Alamat yang dibuka pengguna, tanpa slash akhir. Contoh `https://medevac.contoh.co.id` |
| `COOKIE_SECURE` | `true` bila lewat HTTPS (**wajib di produksi**). `false` hanya untuk uji coba lewat HTTP |
| `HTTP_PORT` | Port host untuk nginx (default `8080`) |

Migrasi berjalan otomatis (`migrate` service) sebelum API start, dan aman diulang.

### Akun pertama

Produksi tidak memakai data seed. Seed hanya membuat data **sintetis** (CLAUDE.md aturan 13):

```bash
# hanya untuk staging/demo: isi SEED_USER_PASSWORD di .env, lalu
bash deploy/seed.sh
```

Untuk produksi, akun admin pertama dibuat lewat SQL/skrip terpisah. Pembuatan akun lewat UI ada di tiket
"Pengguna dan cakupan role" (belum dibuat).

## HTTPS

Container nginx hanya melayani HTTP di `HTTP_PORT`. Pasang reverse proxy HTTPS di host, misalnya Caddy
(sertifikat Let's Encrypt otomatis):

```bash
sudo apt install -y caddy
# /etc/caddy/Caddyfile
medevac.contoh.co.id {
    reverse_proxy localhost:8080
}
sudo systemctl reload caddy
```

Setelah HTTPS aktif: `PUBLIC_URL=https://...`, `COOKIE_SECURE=true`, lalu `docker compose up -d`.
Buka firewall hanya untuk 22, 80, 443 (`sudo ufw allow 80,443/tcp`); port 8080 tidak perlu dibuka ke luar.
Proxy harus meneruskan `X-Forwarded-For` (Caddy melakukannya) agar pembatas login memakai IP klien asli.

## Operasi harian

| Tugas | Perintah |
| --- | --- |
| Update ke versi baru | `git pull && docker compose up -d --build` |
| Lihat log | `docker compose logs -f api` (atau `web`, `db`) |
| Status | `docker compose ps` |
| Restart satu service | `docker compose restart api` |
| Backup database | `bash deploy/backup.sh` (hasil di `backups/`, simpan 14 terakhir) |
| Jadwal backup | `crontab -e` → `0 2 * * * cd /path/ke/medevac && bash deploy/backup.sh >> backups/cron.log 2>&1` |
| Restore | `gunzip -c backups/FILE.sql.gz \| docker compose exec -T db psql -U medevac -d medevac` (ke DB kosong) |
| Hentikan | `docker compose down` (data tetap di volume `pgdata`) |

> `docker compose down -v` **menghapus database**. Jangan dipakai di produksi.

Uji restore secara berkala di mesin lain; backup yang belum pernah diuji restore belum bisa dipercaya
(UAT 10 di `docs/TECHNICAL.md`).

## Keamanan

- `.env` dan `deploy/secrets/` tidak masuk git (sudah di `.gitignore`). Simpan salinannya di tempat aman:
  kehilangan `jwt_private.pem` membuat semua sesi login tidak valid (pengguna cukup login ulang);
  kehilangan `POSTGRES_PASSWORD` tidak menghapus data, tapi DB tidak bisa dibuka tanpa mengubahnya.
- Database tidak membuka port ke host. Hanya nginx yang terbuka.
- API berjalan sebagai user non-root di dalam container.
- Rotasi kunci JWT: ganti `deploy/secrets/jwt_private.pem` dan `JWT_KID`, lalu `docker compose up -d`.
  Semua pengguna harus login ulang.

## Troubleshooting

| Gejala | Penyebab / solusi |
| --- | --- |
| `required variable ... is missing` saat `docker compose` | `.env` belum ada atau belum lengkap: jalankan `bash deploy/setup.sh` |
| `api` berhenti dengan `cannot read JWT_PRIVATE_KEY_PATH` | Izin file kunci. Container berjalan non-root; jalankan `chmod 644 deploy/secrets/jwt_private.pem` (atau pakai `deploy/setup.sh`) |
| `api` tidak pernah healthy | `docker compose logs api`; biasanya `.env` salah atau migrasi gagal (`docker compose logs migrate`) |
| Login berhasil tapi langsung keluar lagi | `COOKIE_SECURE=true` padahal diakses lewat HTTP (cookie ditolak browser). Pakai HTTPS atau set `false` untuk uji coba |
| Tombol/layar muat tapi semua request gagal | `PUBLIC_URL` tidak sama dengan alamat yang dibuka di browser |
| Terlalu banyak percobaan login (429) | Semua klien terlihat satu IP: proxy HTTPS belum meneruskan `X-Forwarded-For` |
| Port 8080 sudah dipakai | Ubah `HTTP_PORT` di `.env` |
