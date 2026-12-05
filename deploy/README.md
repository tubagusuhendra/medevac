# Deploy dengan Docker (Ubuntu)

Satu perintah menjalankan PostgreSQL, API, dan nginx (menyajikan frontend dan meneruskan `/v1` ke API).
Browser hanya bicara ke satu alamat, jadi tidak ada CORS dan cookie refresh (`SameSite=Strict`) berjalan normal.

```
Browser ──HTTPS──> reverse proxy (443) ──> nginx container (HTTP_PORT) ──┬─> SPA statis
                                                                         └─> /v1, /health, /.well-known ──> api ──> db
```

## Prasyarat di server

- Ubuntu 22.04/24.04 dengan Docker Engine + plugin Compose v2 (`docker compose version`).
- Domain yang mengarah ke server **hanya bila** memakai HTTPS (wajib untuk produksi; staging boleh tanpa domain).
- `git`, `openssl`.

## Pemasangan pertama

Dua skenario. Pilih satu.

### A. Staging tanpa domain (HTTP lewat IP server)

Cukup IP server, tanpa sertifikat. **Hanya untuk uji coba dengan data sintetis.**

```bash
git clone https://github.com/tubagusuhendra/medevac.git && cd medevac
bash deploy/setup.sh                       # membuat .env (password DB acak) dan kunci JWT
IP=$(hostname -I | awk '{print $1}')       # atau tulis IP publik server secara manual
sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=http://$IP:8080|" .env
nano .env                                  # isi SEED_USER_PASSWORD (password semua user sintetis)
docker compose up -d --build               # build, migrasi database, lalu start
bash deploy/seed.sh                        # user, master data, dan 24 kasus sintetis
```

Buka `http://IP-SERVER:8080` dan login (mis. `alarm1` / `SEED_USER_PASSWORD`). Port `8080` harus terbuka di firewall
(`sudo ufw allow 8080/tcp`). `COOKIE_SECURE` biarkan `false`: lewat HTTP, browser membuang cookie bertanda `Secure`,
sehingga login terlihat berhasil lalu sesi langsung hilang saat refresh.

Keterbatasan lewat HTTP: password dan token berjalan **tanpa enkripsi** di jaringan. Pakai hanya di jaringan
internal/VPN, jangan dengan data nyata.

### B. Dengan domain dan HTTPS (produksi)

```bash
git clone https://github.com/tubagusuhendra/medevac.git && cd medevac
bash deploy/setup.sh
nano .env                     # PUBLIC_URL=https://domain-anda, COOKIE_SECURE=true
docker compose up -d --build
docker compose ps             # semua service harus Up/healthy
```

Lalu pasang reverse proxy HTTPS (bagian "HTTPS" di bawah).

Isi `.env` yang harus Anda ubah:

| Variabel | Isi |
| --- | --- |
| `PUBLIC_URL` | Alamat yang dibuka pengguna, tanpa slash akhir. Staging: `http://IP:8080`. Produksi: `https://medevac.contoh.co.id` |
| `COOKIE_SECURE` | `false` untuk staging lewat HTTP. `true` bila lewat HTTPS (**wajib di produksi**) |
| `HTTP_PORT` | Port host untuk nginx (default `8080`) |
| `SEED_USER_PASSWORD` | Hanya staging: password semua user sintetis. **Kosongkan di produksi** |

Migrasi berjalan otomatis (`migrate` service) sebelum API start, dan aman diulang.

### Data seed (staging)

```bash
bash deploy/seed.sh        # 24 kasus sintetis (semua status alur web)
bash deploy/seed.sh 100    # jumlah lain (maks 200), mis. untuk mencoba "Muat lebih banyak"
```

Yang dibuat: 5 site (Offshore Platform Alpha … Remote Camp Mahakam), 12 user (`medic1`–`medic5` satu per site),
5 RS rujukan, aset evakuasi, dan kasus lewat service API dengan skenario web (draft, New, Info Returned, Pending
Information, Assigned, Escalated, In Progress evakuasi, Hospital Handover, Resolved, Closed) beserta timeline,
work log, dan audit. Semua sintetis (CLAUDE.md aturan 13). Aman diulang: yang sudah ada dilewati, tidak digandakan.

| Username | Peran |
| --- | --- |
| `admin` | Admin Sistem (Master data) |
| `alarm1`, `alarm2` | Alarm Center (antrean, penugasan dokter) |
| `dokter.utama`, `dokter.cadangan` | Dokter |
| `pjklinik`, `viewer` | PJ Klinik, Viewer Pertamina |
| `medic1` … `medic5` | Site Medic (satu kapal tiap akun) |

Password semuanya `SEED_USER_PASSWORD` di `.env`. Untuk menambah kasus: `docker compose run --rm api python -m seed_cases 100 --force`.
Mengulang dari nol (**menghapus semua data staging**): `docker compose down -v && docker compose up -d --build && bash deploy/seed.sh`.

`seed.sh` menolak berjalan bila `COOKIE_SECURE=true` (terlihat seperti produksi); untuk staging di belakang HTTPS
tambahkan `ALLOW_SEED=true` ke `.env`. **Jangan seed di produksi.** Akun admin pertama produksi dibuat lewat SQL/skrip
terpisah; layar "Pengguna dan role" belum ada.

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

## Melihat isi MinIO (lampiran kasus)

MinIO **sengaja tidak punya port publik**: bucket berisi foto dan dokumen pasien. Hanya `api` yang menjangkaunya di
jaringan internal Docker. Untuk melihat isinya, buka port sementara di `127.0.0.1` server lalu akses lewat SSH tunnel
(pola yang sama dengan akses database di bawah).

**1. Buka port (di server):**

```bash
docker compose -f docker-compose.yml -f docker-compose.minio-access.yml up -d minio
```

Console MinIO di `127.0.0.1:9001` dan API S3 di `127.0.0.1:9000` milik server, tidak bisa dijangkau dari luar.
Bentrok port? Set `MINIO_CONSOLE_PORT` / `MINIO_API_PORT` di `.env`.

**2. Tunnel dari laptop:**

```bash
ssh -L 9001:127.0.0.1:9001 -L 9000:127.0.0.1:9000 user@IP-SERVER   # biarkan terbuka
```

Buka http://localhost:9001 di browser laptop. Login: `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` dari `.env` server
(`grep MINIO_ROOT .env`). Bucket: `medevac-attachments`, objek per kasus di `cases/<case_id>/<attachment_id>`
(nama file asli ada di tabel `attachments`, bukan di MinIO).

**3. Tutup lagi setelah selesai:**

```bash
docker compose up -d minio        # tanpa file tambahan: port hilang
```

Aturan:
- Jangan mengubah atau menghapus objek dari console: baris `attachments` akan menunjuk ke file yang hilang.
  Hapus lampiran lewat aplikasi (soft delete, tercatat audit).
- Akses lewat console **tidak tercatat** di audit aplikasi. Untuk produksi, batasi ke admin infrastruktur dan catat
  alasannya; untuk melihat lampiran satu kasus, pakai aplikasi (unduhan diaudit).
- Jangan bagikan password root. Bila orang lain perlu akses baca, buat user terpisah dengan policy `readonly`
  di console (Identity → Users).
- Backup: salin volume `miniodata` bersama backup database (keduanya harus dari waktu yang sama).

## Melihat isi database

Port PostgreSQL **sengaja tidak dibuka** ke luar. Jangan mem-publish `5432` ke internet: password DB akan
diserang dan datanya (pada produksi: data pasien) ikut terekspos. Tiga cara aman, dari yang paling sederhana:

**1. psql di dalam container (tanpa port apa pun).** Cukup SSH ke server:

```bash
bash deploy/psql.sh                                          # shell interaktif
bash deploy/psql.sh -c "select operational_status, count(*) from cases group by 1"
```

Di dalam `psql`: `\dt` daftar tabel, `\d cases` struktur tabel, `\q` keluar.

**2. Klien GUI (DBeaver, TablePlus, DataGrip) lewat SSH tunnel.** Buka port DB hanya di `127.0.0.1` server:

```bash
# di server, sekali saja
docker compose -f docker-compose.yml -f docker-compose.db-access.yml up -d db
```

Di klien GUI pakai koneksi *SSH tunnel*: SSH host = IP server dan user SSH Anda; database host = `127.0.0.1`,
port `5432`, database `medevac`, user `medevac`, password = `POSTGRES_PASSWORD` di `.env`. Atau dari terminal laptop:

```bash
ssh -L 5432:127.0.0.1:5432 user@IP-SERVER      # biarkan terbuka, lalu sambungkan GUI ke localhost:5432
```

Port hanya terikat ke `127.0.0.1` server, jadi tidak bisa dijangkau dari luar tanpa login SSH
(diuji: koneksi ke IP publik ditolak). Bentrok dengan Postgres lain? Set `DB_PORT=15432` di `.env`.
Setelah selesai, tutup lagi: `docker compose up -d db` (tanpa file tambahan).

**3. Hanya baca, untuk orang lain.** Jangan bagikan password `medevac`. Buat user baca-saja:

```bash
bash deploy/psql.sh -c "create role viewer_ro login password 'GANTI';
  grant connect on database medevac to viewer_ro; grant usage on schema public to viewer_ro;
  grant select on all tables in schema public to viewer_ro;"
```

Pada produksi, isi tabel pasien tidak boleh dibaca Admin Sistem (CLAUDE.md aturan 3); akses DB langsung
melewati aturan itu, jadi batasi ke orang yang memang berwenang dan catat siapa yang mengakses.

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
| Login berhasil tapi langsung keluar lagi | `COOKIE_SECURE=true` padahal diakses lewat HTTP (cookie ditolak browser). Set `false` untuk staging lewat HTTP, lalu `docker compose up -d` |
| `seed.sh` menolak berjalan | `COOKIE_SECURE=true` terdeteksi sebagai produksi. Khusus staging di belakang HTTPS, tambahkan `ALLOW_SEED=true` |
| Login gagal dengan "Tidak dapat terhubung ke server" padahal `curl localhost:8080/health` OK | Frontend lama yang memakai `crypto.randomUUID()` (tidak ada di HTTP non-localhost). `git pull && docker compose up -d --build web`, lalu hard refresh (Ctrl+Shift+R) |
| Tombol/layar muat tapi semua request gagal | `PUBLIC_URL` tidak sama dengan alamat yang dibuka di browser |
| Terlalu banyak percobaan login (429) | Semua klien terlihat satu IP: proxy HTTPS belum meneruskan `X-Forwarded-For` |
| Port 8080 sudah dipakai | Ubah `HTTP_PORT` di `.env` |
