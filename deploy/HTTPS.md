# HTTPS dengan Caddy (aplikasi + console MinIO)

Kenapa wajib: browser hanya mengizinkan **Geolocation API** (tombol "Ambil Lokasi Saat Ini") di HTTPS atau `localhost`.
Lewat `http://IP:8080` peta dan input manual tetap jalan, tapi GPS diblokir browser. HTTPS juga melindungi password,
cookie sesi (`COOKIE_SECURE=true`), dan file pasien.

```
Browser ──HTTPS 443──> Caddy (host) ──┬─> 127.0.0.1:8080  nginx container (SPA + /v1 → api)
                                      └─> 127.0.0.1:9001  console MinIO (hanya IP yang diizinkan)
```

- **Caddy** (di host): sertifikat Let's Encrypt otomatis + perpanjangan, redirect HTTP → HTTPS.
- **nginx** (container `web`) tetap dipakai: menyajikan SPA, meneruskan `/v1` ke API, header keamanan
  (`Referrer-Policy` yang dibutuhkan tile OpenStreetMap). Caddy tidak menggantikannya.

## Tanpa domain: sslip.io

`103-54-170-156.sslip.io` dijawab DNS publik sslip.io dengan IP `103.54.170.156` (begitu juga subdomain
`minio.103-54-170-156.sslip.io`). Hanya DNS; lalu lintas aplikasi **tidak** lewat server mereka, sertifikatnya asli
dari Let's Encrypt.

| | |
| --- | --- |
| Cocok untuk | dev/staging dengan **data sintetis** |
| Syarat | IP publik; port **80 dan 443** terbuka dari internet (Let's Encrypt memverifikasi lewat port 80) |
| Risiko | bergantung pada DNS sslip.io; nama host tercatat di log publik Certificate Transparency (server lebih cepat ditemukan pemindai, pastikan password kuat) |
| Produksi | pakai domain resmi; ganti host di Caddyfile, langkah lainnya sama |

Contoh di bawah memakai server dev `103.54.170.156`. Ganti dengan IP/domain Anda.

## Langkah

Jalankan di server (`ssh`), dari root repo (folder yang berisi `docker-compose.yml` dan `.env`).

### 1. Buka port 80 dan 443

```bash
sudo ufw allow 80,443/tcp && sudo ufw status
sudo ss -ltnp | grep -E ':(80|443) '      # harus kosong: tidak ada nginx/apache di host yang memakai port ini
```

Server cloud/VPS: buka juga 80 dan 443 (TCP, dari `0.0.0.0/0`) di firewall/Security Group panel provider.
Cek dari laptop: `curl -m 5 http://103.54.170.156` boleh error "connection refused" (belum ada Caddy), tapi **jangan**
timeout. Timeout = masih diblokir firewall.

### 2. Pasang Caddy (repo resmi)

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
caddy version
```

### 3. Pasang Caddyfile

```bash
curl -4 -s ifconfig.me; echo              # IP publik Anda saat ini (jalankan di LAPTOP Anda, bukan server)
sudo cp deploy/Caddyfile.example /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile
```

Ubah:
- host `103-54-170-156.sslip.io` bila IP server berbeda;
- `198.51.100.7/32` di blok `minio.` dengan IP laptop/kantor/VPN Anda (beberapa IP dipisah spasi, mis.
  `@luar not remote_ip 198.51.100.7/32 203.0.113.0/24`). Tanpa ini console MinIO terbuka ke seluruh internet.

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo journalctl -u caddy -n 50 --no-pager | grep -iE "certificate obtained|error"
```

Tunggu sampai muncul `certificate obtained successfully` untuk **kedua** host. Gagal? Lihat Troubleshooting;
**jangan reload berulang-ulang** (Let's Encrypt membatasi jumlah percobaan gagal).

### 4. Ubah `.env` server

```bash
nano .env
```

```
PUBLIC_URL=https://103-54-170-156.sslip.io
COOKIE_SECURE=true
# Hanya Caddy yang boleh ke nginx; Docker melewati aturan ufw, jadi tutup lewat bind, bukan ufw.
HTTP_PORT=127.0.0.1:8080
# Console MinIO hanya di localhost (Caddy yang membukanya lewat HTTPS)
MINIO_CONSOLE_BIND=127.0.0.1
MINIO_BROWSER_REDIRECT_URL=https://minio.103-54-170-156.sslip.io
```

Masih perlu `bash deploy/seed.sh` di staging? Tambahkan `ALLOW_SEED=true` (seed menolak jalan bila
`COOKIE_SECURE=true`).

Bila sebelumnya port 9001 dibuka lewat ufw (bagian "Staging tanpa domain" di `README.md`), tutup:
`sudo ufw status numbered` lalu `sudo ufw delete <nomor aturan 9001>`.

### 5. Restart stack

```bash
docker compose up -d
docker compose ps
```

### 6. Verifikasi

```bash
H=103-54-170-156.sslip.io
curl -s  https://$H/health                                   # {"status":"ok"}
curl -sI https://$H/site-medic | grep -iE "^HTTP|referrer"    # 200 + strict-origin-when-cross-origin
curl -sI http://$H | grep -i location                         # 308 -> https://...
curl -sI https://minio.$H | grep -i "^HTTP"                   # 200 dari IP yang diizinkan, 403 dari IP lain
```

Dari laptop **di luar** daftar IP: `https://minio.103-54-170-156.sslip.io` harus `403 Forbidden`.
Dari mana pun: `http://103.54.170.156:8080` dan `:9001` harus tidak terjangkau (timeout/refused).

### 7. Uji di browser / HP

1. Buka `https://103-54-170-156.sslip.io`, login `medic1` (password = `SEED_USER_PASSWORD`).
2. Buka/buat kasus → **Ambil Lokasi Saat Ini** → izinkan lokasi → koordinat terisi, peta OSM tampil.
3. Unggah satu lampiran (foto) → tombol **Lihat** menampilkan file.
4. Console: buka `https://minio.103-54-170-156.sslip.io`, login `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`
   (`grep MINIO_ROOT .env`), bucket `medevac-attachments` berisi file tadi.

## Troubleshooting

| Gejala | Penyebab / solusi |
| --- | --- |
| Log Caddy: `timeout during connect` / `connection refused` saat minta sertifikat | Port 80 tertutup dari internet (ufw atau firewall provider). Buka, lalu `sudo systemctl reload caddy` sekali |
| Log Caddy: `too many failed authorizations` / `rateLimited` | Terlalu banyak percobaan gagal. Tunggu ±1 jam setelah firewall diperbaiki |
| `bind: address already in use` di Caddy | Ada web server lain di host di port 80/443: `sudo ss -ltnp \| grep -E ':(80\|443) '`, hentikan |
| Login berhasil lalu langsung keluar | `COOKIE_SECURE=true` tapi dibuka lewat `http://...:8080`. Selalu lewat `https://` |
| Login gagal karena CORS / origin | `PUBLIC_URL` belum diganti ke `https://...` atau stack belum di-`up -d` ulang |
| Console MinIO login berputar kembali ke halaman login | `MINIO_BROWSER_REDIRECT_URL` tidak sama dengan alamat yang dibuka; perbaiki lalu `docker compose up -d minio` |
| Console MinIO `403 Forbidden` dari IP Anda | IP publik Anda berubah (ISP/seluler). Cek `curl -4 ifconfig.me`, perbarui `remote_ip`, reload Caddy |
| "Ambil lokasi otomatis hanya tersedia lewat HTTPS" | Halaman dibuka lewat `http://`. Buka alamat `https://` |
| GPS ditolak walau HTTPS | Izin lokasi browser/HP diblokir untuk situs ini: buka pengaturan situs, izinkan Lokasi |

## Rollback ke HTTP

```bash
# .env: PUBLIC_URL=http://103.54.170.156:8080, COOKIE_SECURE=false, HTTP_PORT=8080
docker compose up -d
sudo systemctl stop caddy
```
