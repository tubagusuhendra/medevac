# Deploy dengan Docker (Ubuntu)

Satu perintah (`docker compose up -d`) menjalankan PostgreSQL, MinIO, API, dan nginx. Di depannya ada **Caddy di host**
untuk HTTPS. Browser hanya bicara ke satu alamat, jadi tidak ada CORS dan cookie refresh (`SameSite=Strict`) berjalan
normal.

## Arsitektur

```
                     host (Ubuntu)                         docker compose, network `internal`
Browser ──HTTPS 443──> Caddy ──> 127.0.0.1:8080 ──> web (nginx) ──┬─> SPA statis (dist/)
   │                   (TLS,                                       └─> /v1, /health, /.well-known ──> api ──┬─> db (PostgreSQL 16)
   │                    sertifikat                                                                          └─> minio (S3 API :9000)
   └──HTTPS 443──────> Caddy ──> 127.0.0.1:9001 ──> minio console (hanya IP admin)
```

| Komponen | Di mana | Tugas | Terbuka ke luar? |
| --- | --- | --- | --- |
| **Caddy** | host (systemd) | HTTPS + sertifikat Let's Encrypt otomatis, HTTP → HTTPS, batasi IP console MinIO | 80, 443 |
| **web (nginx)** | container | sajikan SPA, proxy `/v1` ke API (same origin), header keamanan (`Referrer-Policy` untuk tile peta, `X-Frame-Options`, `nosniff`), cache aset | tidak (`127.0.0.1:HTTP_PORT`) |
| **api** | container | FastAPI (uvicorn), user non-root | tidak |
| **migrate** | container sekali jalan | `alembic upgrade head` sebelum `api` start | tidak |
| **db** | container | PostgreSQL 16, volume `pgdata` | tidak |
| **minio** | container | file lampiran (bucket privat), volume `miniodata`. API S3 hanya untuk `api` | console via Caddy saja |

**nginx tetap dipakai**, Caddy tidak menggantikannya: Caddy hanya mengurus TLS di pinggir, nginx bagian dari image
aplikasi (SPA + routing + header). Jadi image yang sama jalan di staging dan produksi; yang berbeda hanya reverse proxy
TLS di depannya. Caddy boleh diganti reverse proxy lain milik infrastruktur (F5, HAProxy, load balancer cloud,
nginx host) selama ia meneruskan `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` ke `127.0.0.1:8080`.

Peta (tile OpenStreetMap) dimuat langsung oleh browser dari `tile.openstreetmap.org`, bukan lewat server.
Geolocation ("Ambil Lokasi Saat Ini") **hanya jalan di HTTPS**, jadi semua lingkungan yang dipakai Site Medic wajib HTTPS.

### Lingkungan

| | Dev server (sekarang) | Produksi |
| --- | --- | --- |
| Alamat | `https://103-54-170-156.sslip.io` (tanpa domain, [sslip.io](HTTPS.md#tanpa-domain-sslipio)) | domain resmi, mis. `https://medevac.pertamina.com` |
| Sertifikat | Let's Encrypt via Caddy | Let's Encrypt via Caddy, **atau** sertifikat korporat di reverse proxy/load balancer milik TI |
| Data | sintetis (`deploy/seed.sh`) | nyata; seed dilarang |
| Console MinIO | `minio.<host>` via Caddy, allowlist IP | idem, hanya IP VPN/kantor admin |
| `.env` beda | `SEED_USER_PASSWORD`, `ALLOW_SEED=true` | `SEED_USER_PASSWORD` kosong, tanpa `ALLOW_SEED` |

Sama di keduanya: `PUBLIC_URL=https://...`, `COOKIE_SECURE=true`, `HTTP_PORT=127.0.0.1:8080`,
`MINIO_CONSOLE_BIND=127.0.0.1`. Langkah HTTPS lengkap: [`HTTPS.md`](HTTPS.md).

## Prasyarat di server

- Ubuntu 22.04/24.04 dengan Docker Engine + plugin Compose v2 (`docker compose version`).
- Domain yang mengarah ke server **hanya bila** memakai HTTPS (wajib untuk produksi; staging boleh tanpa domain).
- `git`, `openssl`.

## Pemasangan pertama

Dua skenario. Pilih satu.

### A. Uji cepat lewat HTTP (IP server, tanpa HTTPS)

Cukup IP server, tanpa sertifikat. **Hanya untuk uji coba singkat dengan data sintetis**; tombol "Ambil Lokasi" tidak
jalan (browser memblokir GPS di HTTP). Untuk staging yang dipakai tim, lanjut ke [`HTTPS.md`](HTTPS.md) (sslip.io,
tanpa domain).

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

### B. Dengan HTTPS (staging via sslip.io, atau produksi dengan domain)

```bash
git clone https://github.com/tubagusuhendra/medevac.git && cd medevac
bash deploy/setup.sh
nano .env                     # PUBLIC_URL=https://domain-anda, COOKIE_SECURE=true
docker compose up -d --build
docker compose ps             # semua service harus Up/healthy
```

Lalu pasang Caddy untuk HTTPS: [`HTTPS.md`](HTTPS.md) langkah 1 sampai 7. Isi juga `HTTP_PORT=127.0.0.1:8080` agar
nginx hanya bisa dicapai lewat Caddy (Docker melewati aturan ufw).

Isi `.env` yang harus Anda ubah:

| Variabel | Isi |
| --- | --- |
| `PUBLIC_URL` | Alamat yang dibuka pengguna, tanpa slash akhir. Staging: `http://IP:8080`. Produksi: `https://medevac.contoh.co.id` |
| `COOKIE_SECURE` | `false` untuk staging lewat HTTP. `true` bila lewat HTTPS (**wajib di produksi**) |
| `HTTP_PORT` | Port host untuk nginx. Di belakang Caddy: `127.0.0.1:8080` (hanya lokal). Uji cepat HTTP: `8080` |
| `GEO_MISMATCH_KM` | Ambang (km) jarak lokasi kasus dari posisi kapal terakhir sebelum ditandai di Alarm Center (default `5`) |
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
(sertifikat Let's Encrypt otomatis). **Langkah lengkap (termasuk tanpa domain via sslip.io dan console MinIO):
[`HTTPS.md`](HTTPS.md), Caddyfile siap pakai: [`Caddyfile.example`](Caddyfile.example).** Ringkasnya:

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

## MinIO console (lampiran kasus)

Console web MinIO dipakai untuk melihat bucket dan file lampiran. Login memakai `MINIO_ROOT_USER` /
`MINIO_ROOT_PASSWORD` dari `.env` server (`grep MINIO_ROOT .env`). Bucket: `medevac-attachments`, file per kasus di
`cases/<case_id>/<attachment_id>` (nama file asli ada di tabel `attachments`).

Yang dibuka hanya **console (port 9001)**. API S3 MinIO (9000) tetap tidak dipublikasikan; hanya container `api`
yang memakainya.

### Produksi: lewat HTTPS dengan subdomain

Console tetap terikat ke `127.0.0.1:9001` (default), Caddy di host menyajikannya lewat HTTPS:

```bash
# .env
MINIO_BROWSER_REDIRECT_URL=https://minio.contoh.co.id
# /etc/caddy/Caddyfile (tambahkan di bawah blok aplikasi)
minio.contoh.co.id {
    # Batasi ke IP kantor/VPN. Hapus baris @luar + respond bila memang harus terbuka untuk semua IP.
    @luar not remote_ip 203.0.113.0/24
    respond @luar 403
    reverse_proxy localhost:9001
}
```

```bash
docker compose up -d minio && sudo systemctl reload caddy
```

Buka `https://minio.contoh.co.id`. DNS subdomain harus mengarah ke server; sertifikat dibuat otomatis oleh Caddy.

### Staging tanpa domain: langsung ke port

```bash
# .env
MINIO_CONSOLE_BIND=0.0.0.0
docker compose up -d minio
sudo ufw allow from <IP-ANDA> to any port 9001 proto tcp   # batasi ke IP Anda, bukan ke semua
```

Buka `http://IP-SERVER:9001`. Lewat HTTP password root terkirim **tanpa enkripsi**: hanya untuk staging dengan
data sintetis, jangan di produksi.

### Aturan

- **Console memberi akses penuh ke semua foto dan dokumen pasien dengan password root.** Pakai password panjang
  acak (dibuat `setup.sh`), HTTPS, dan batasi IP. Jangan bagikan password ke orang di luar admin infrastruktur.
- Console edisi ini hanya *Object Browser* (lihat, unggah, hapus objek, buat bucket); tidak ada menu user/policy,
  jadi semua yang login memakai akun root yang sama.
- **Jangan menghapus atau mengubah objek dari console:** baris `attachments` akan menunjuk ke file yang hilang.
  Hapus lampiran lewat aplikasi (soft delete, tercatat audit).
- Akses lewat console **tidak tercatat** di audit aplikasi. Untuk melihat lampiran satu kasus, pakai aplikasi
  (setiap unduhan diaudit).
- Menutup console: `MINIO_CONSOLE_BIND=127.0.0.1` dan hapus blok Caddy, lalu `docker compose up -d minio`.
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

## Ingest Gateway (data perangkat kapal)

Stack terpisah `deploy/ingest/` (desain: `docs/INGEST_GATEWAY.md`): **Nginx stream** (TLS 1.2/1.3, limit koneksi per IP)
→ **ingest** (`medevac-gateway`, tanpa DB) → `POST /v1/ingest/raw` di `api` lewat network `medsa_ingest_net`. Port publik
hanya `INGEST_TLS_PORT`; container ingest tidak mem-publish port. Tidak lewat Caddy (bukan HTTP).

Pertama kali (setelah stack aplikasi jalan, karena stack itu membuat `medsa_ingest_net`):

```bash
cp deploy/ingest/.env.example deploy/ingest/.env
# INGEST_API_KEY = key asli gateway; SHA-256-nya harus sama dengan GATEWAY_API_KEY_SHA256 di .env aplikasi
# sertifikat: produksi dari CA yang dipercaya device (TODO(VENDOR)); uji cepat self-signed:
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj /CN=<host> \
  -addext subjectAltName=DNS:<host>,IP:<ip-server> \
  -keyout deploy/ingest/certs/privkey.pem -out deploy/ingest/certs/fullchain.pem
docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env up -d --build
sudo ufw allow <INGEST_TLS_PORT>/tcp   # batasi ke IP publik kapal bila statis (IS-05)
```

Server yang sudah jalan sebelum fitur ini: `docker compose up -d` sekali supaya `api` ikut `medsa_ingest_net`.

Catatan: Docker mem-publish port melewati ufw. Pembatasan IP kapal yang pasti: `INGEST_ALLOWED_CIDRS` atau `allow`/`deny`
di `deploy/ingest/nginx.conf.template`, selain firewall provider.

Uji dari luar (sintetis): `cd medevac-gateway && uv run python -m gateway.simulator --tls --cafile
../deploy/ingest/certs/fullchain.pem --host <host> --port <INGEST_TLS_PORT> --count 3 --resend`. Hasil: `AA` per pesan,
baris di `ingest_events` (`bash deploy/psql.sh -c "select source_ref, host(source_ip), status from ingest_events"`).

Rotasi sertifikat: ganti file di `deploy/ingest/certs/`, lalu
`docker compose -f deploy/ingest/docker-compose.yml exec nginx nginx -s reload`.

## Keamanan

- `.env` dan `deploy/secrets/` tidak masuk git (sudah di `.gitignore`). Simpan salinannya di tempat aman:
  kehilangan `jwt_private.pem` membuat semua sesi login tidak valid (pengguna cukup login ulang);
  kehilangan `POSTGRES_PASSWORD` tidak menghapus data, tapi DB tidak bisa dibuka tanpa mengubahnya.
- Database dan API S3 MinIO tidak membuka port ke host. nginx dan console MinIO terikat ke `127.0.0.1`; yang terbuka
  ke internet hanya Caddy (80/443).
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
