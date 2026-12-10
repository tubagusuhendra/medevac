# Deploy Ingest Gateway di server staging

Gateway menerima data monitor Contec (HL7/MLLP di dalam TLS) dan meneruskannya ke API. Desain: `docs/INGEST_GATEWAY.md`.
Panduan ini untuk **server staging yang sudah menjalankan aplikasi** (`deploy/README.md` + `deploy/HTTPS.md`, mis.
`103-54-170-156.sslip.io`). Hanya data sintetis (CLAUDE.md aturan 13).

```
device / simulator ──TLS :6661──> nginx (stream) ──PROXY v1──> ingest ──HTTP──> api ──> db
                     stack medsa-ingest (folder ini)                stack medevac (root repo)
                     network ingest_internal         network medsa_ingest_net (api + ingest saja)
```

Gateway tidak punya akses DB. Port publik hanya `INGEST_TLS_PORT`; Caddy tidak dipakai (bukan HTTP).

## 0. Prasyarat

- Stack aplikasi jalan dan sehat: `docker compose ps` dari root repo.
- Kode dari branch yang berisi gateway (`feat/ingest-gateway`, atau `main` setelah di-merge).
- Port TLS ingest (default `6661/tcp`) bisa dibuka di firewall provider.

Semua perintah dijalankan di server, dari **root repo**. Singkatan yang dipakai di bawah:

```bash
IC="docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env"
```

## 1. Update aplikasi

```bash
git fetch && git switch feat/ingest-gateway && git pull
docker compose up -d --build        # migrasi 015 (ingest_events) + api ikut network medsa_ingest_net
docker compose ps                   # api healthy
docker network ls | grep medsa_ingest_net
```

`up -d` membuat ulang container yang berubah (api, worker). Data aman di volume.

## 2. API key gateway

Gateway memakai key yang sama dengan `GATEWAY_API_KEY_SHA256` di `.env` aplikasi (hanya SHA-256 yang disimpan di sana).
`deploy/setup.sh` mencetak key aslinya sekali saat instalasi. Bila key itu tidak tersimpan, buat baru:

```bash
KEY=$(openssl rand -hex 32)
sed -i "s|^GATEWAY_API_KEY_SHA256=.*|GATEWAY_API_KEY_SHA256=$(printf %s "$KEY" | sha256sum | cut -d' ' -f1)|" .env
docker compose up -d api worker     # env baru terbaca setelah container dibuat ulang
echo "$KEY"                         # dipakai di langkah 3; simulate_monitor.py juga harus pakai key ini
```

## 3. Konfigurasi `deploy/ingest/.env`

```bash
cp deploy/ingest/.env.example deploy/ingest/.env
chmod 600 deploy/ingest/.env
nano deploy/ingest/.env
```

| Variabel | Staging |
| --- | --- |
| `INGEST_API_KEY` | key dari langkah 2 |
| `INGEST_API_URL` | `http://api:8000` (biarkan: satu server, lewat `medsa_ingest_net`) |
| `INGEST_TLS_PORT` | `6661` (atau port yang diminta vendor) |
| `INGEST_ALLOWED_CIDRS` | kosong saat uji dengan simulator; isi IP publik kapal/kantor saat uji monitor asli |

Sisanya biarkan default.

## 4. Sertifikat TLS

Nginx membaca dua file di `deploy/ingest/certs/` (tidak masuk git): `fullchain.pem` (sertifikat) dan `privkey.pem`
(kunci privat). Pilih **satu** cara di bawah.

Isi dulu dua variabel ini di shell. Keduanya dipakai di pilihan A **dan** B:

```bash
H=103-54-170-156.sslip.io      # hostname server, sama dengan yang dipakai aplikasi di Caddy
IP=103.54.170.156              # IP publik server (hanya dipakai pilihan A)
```

| | Pilihan A: self-signed | Pilihan B: salin dari Caddy |
| --- | --- | --- |
| Dipercaya oleh | hanya klien yang diberi file `fullchain.pem` (`--cafile`) | semua klien dengan CA publik bawaan (Let's Encrypt) |
| Cocok untuk | uji simulator; monitor yang bisa upload CA sendiri | monitor yang hanya percaya CA publik |
| Device menuju IP, bukan hostname | bisa (IP ada di SAN) | **tidak bisa** (Let's Encrypt tidak menerbitkan sertifikat untuk IP) |
| Perpanjangan | 365 hari, manual | ikut Caddy (~60 hari), tapi salinan harus diulang manual |

### Pilihan A: self-signed

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=$H" \
  -addext "subjectAltName=DNS:$H,IP:$IP" \
  -keyout deploy/ingest/certs/privkey.pem -out deploy/ingest/certs/fullchain.pem
```

### Pilihan B: salin sertifikat Let's Encrypt milik Caddy

Caddy sudah punya sertifikat untuk `$H` (dari `deploy/HTTPS.md`). Sertifikat berlaku per hostname, bukan per port, jadi
bisa dipakai juga untuk port `6661`. Caddy menyimpannya di folder bernama sama dengan hostname:

1. Cari folder sertifikat. `sudo sh -c` wajib: folder Caddy hanya bisa dibaca root, jadi pola `*` harus diurai oleh
   root, bukan oleh shell Anda.

   ```bash
   D=$(sudo sh -c "ls -d /var/lib/caddy/.local/share/caddy/certificates/*/$H")
   echo "$D"
   # contoh: /var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/103-54-170-156.sslip.io
   ```

2. Bila `echo` kosong, cari di seluruh disk (Caddy bisa menyimpan di lokasi lain, mis. `/root/.local/share/caddy`):

   ```bash
   sudo find / -name "$H.crt" -not -path "/proc/*" 2>/dev/null
   D=<folder dari hasil find, tanpa nama file>
   ```

   Masih kosong: Caddy belum punya sertifikat untuk `$H`. Cek
   `sudo journalctl -u caddy --no-pager | grep -i "certificate obtained"` dan selesaikan `deploy/HTTPS.md` dulu.

3. Salin:

   ```bash
   sudo cp "$D/$H.crt" deploy/ingest/certs/fullchain.pem
   sudo cp "$D/$H.key" deploy/ingest/certs/privkey.pem
   ```

File salinan milik root dengan mode `600`. Tidak masalah, karena nginx di container membacanya sebagai root.

#### Perpanjang salinan (pilihan B, tiap ~60 hari)

> Hanya setelah stack gateway berjalan (langkah 6). Saat pemasangan pertama **lewati** bagian ini dan lanjut ke
> "Cek hasil", lalu langkah 5.

Caddy memperbarui sertifikatnya sendiri, tetapi file di `deploy/ingest/certs/` tetap yang lama. Jalankan dari root repo
(`/opt/medevac`):

1. Lihat kapan salinan kedaluwarsa:

   ```bash
   sudo openssl x509 -enddate -noout -in deploy/ingest/certs/fullchain.pem
   ```

2. Isi lagi variabel hostname (shell baru tidak mengingatnya):

   ```bash
   H=103-54-170-156.sslip.io
   D=$(sudo sh -c "ls -d /var/lib/caddy/.local/share/caddy/certificates/*/$H")
   echo "$D"      # kosong? pakai folder yang sama dengan saat pertama memasang (hasil find)
   ```

3. Salin sertifikat terbaru dari Caddy:

   ```bash
   sudo cp "$D/$H.crt" deploy/ingest/certs/fullchain.pem
   sudo cp "$D/$H.key" deploy/ingest/certs/privkey.pem
   ```

4. Muat ulang nginx **gateway** (service `nginx` di stack ini, bukan `web` milik aplikasi), tanpa memutus koneksi:

   ```bash
   docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env exec nginx nginx -s reload
   ```

   `service "nginx" is not running`: stack belum jalan atau nginx berhenti. Cek
   `docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env ps -a` dan tabel "Masalah umum saat start" di langkah 7.

5. Pastikan tanggal sudah baru, di file **dan** di port yang dilayani:

   ```bash
   sudo openssl x509 -enddate -noout -in deploy/ingest/certs/fullchain.pem
   echo | openssl s_client -connect "$H:6661" -servername "$H" 2>/dev/null | openssl x509 -noout -enddate
   ```

   Kedua tanggal harus sama dan lebih baru dari langkah 1.

### Cek hasil (A atau B)

```bash
sudo openssl x509 -noout -subject -ext subjectAltName -enddate -in deploy/ingest/certs/fullchain.pem
# subject dan SAN harus berisi $H (pilihan A juga IP)
```

## 5. Buka port

```bash
sudo ufw allow 6661/tcp
```

Buka juga `6661/tcp` di firewall/Security Group panel provider. Docker mem-publish port melewati ufw, jadi pembatasan IP
yang pasti ada di `INGEST_ALLOWED_CIDRS` atau firewall provider, bukan ufw.

## 6. Jalankan

```bash
$IC up -d --build
$IC ps                                # ingest (healthy), nginx (Up)
$IC logs --tail 20 ingest             # "ingest listening port=2575 proxy_protocol=True"
```

`ingest` baru healthy bila port listen **dan** `GET /health` API terjangkau; nginx menunggu ingest healthy.

## 7. Verifikasi

**Dari server**, lewati nginx, cek jalur ingest ke API:

```bash
$IC exec ingest python -m gateway.simulator --port 2575 --proxy-ip 203.0.113.10 --count 2 --resend
# 4 baris "SIM-... AA"
```

**Dari laptop**, lewat internet + TLS (butuh `uv`; `--cafile` hanya untuk self-signed, salin dulu `fullchain.pem`):

```bash
cd medevac-gateway
uv run python -m gateway.simulator --tls --cafile fullchain.pem --host 103-54-170-156.sslip.io --port 6661 --count 3
openssl s_client -connect 103-54-170-156.sslip.io:6661 -tls1_1 </dev/null   # harus gagal (IS-09)
```

**Hasil di database:**

```bash
bash deploy/psql.sh -c "select source_ref, host(source_ip), status, received_at from ingest_events order by received_at desc limit 10"
```

`source_ip` harus IP publik laptop/kapal, bukan IP container. Kirim ulang tidak menambah baris.

| Gejala | Arti |
| --- | --- |
| Semua `AA`, baris ada | Lulus |
| `AE` | API tidak menyimpan. Lihat `$IC logs ingest`: `store_failed:HTTPError:401` = `INGEST_API_KEY` tidak cocok dengan `GATEWAY_API_KEY_SHA256` (atau `api` belum dibuat ulang setelah `.env` diubah); `:404` = image `api` belum berisi `/v1/ingest/raw`, `docker compose up -d --build api`; `URLError` / `TimeoutError` = api mati atau tidak satu network |
| `closed` tanpa ACK | Ditolak: tanpa TLS, IP di luar `INGEST_ALLOWED_CIDRS`, pesan > `INGEST_MAX_MESSAGE_BYTES` |
| Timeout dari laptop | Port 6661 belum terbuka di firewall provider |
| Error sertifikat di simulator | `--cafile` salah atau hostname tidak ada di SAN |

### Masalah umum saat start

| Gejala (`$IC ps -a`, `$IC logs ingest nginx`) | Penyebab dan perbaikan |
| --- | --- |
| `nginx` tidak ada / `Created`, `ingest` `unhealthy` | nginx menunggu ingest sehat. Ingest tidak menjangkau API: jalankan `docker compose up -d` di root (api ikut `medsa_ingest_net`), cek `INGEST_API_URL=http://api:8000` |
| `network medsa_ingest_net ... not found` | Stack aplikasi belum diperbarui: `docker compose up -d` di root dulu |
| `nginx` `Exited`, log `cannot load certificate` | File di `deploy/ingest/certs/` tidak ada atau nama salah (harus `fullchain.pem` dan `privkey.pem`) |
| `nginx` `Exited`, log `bind() ... address already in use` | Port `INGEST_TLS_PORT` dipakai proses lain: `sudo ss -ltnp \| grep 6661` |

Catatan: nginx gateway **bukan** nginx `web` aplikasi. `web` melayani HTTP di belakang Caddy; nginx gateway melayani
TCP/TLS (modul `stream`) di port 6661 untuk monitor. Keduanya sengaja terpisah.

## 8. Uji monitor Contec asli

1. Isi `INGEST_ALLOWED_CIDRS` dengan IP publik lokasi monitor, lalu `$IC up -d`.
2. Di setting monitor: tujuan = hostname (atau IP) server, port `6661`, TLS aktif. `TODO(VENDOR)`: CA yang dipercaya,
   apakah monitor mendukung TLS sama sekali.
3. Pantau `$IC logs -f ingest`; tiap pesan muncul `stored ... source_ref=<MSH-3^MSH-4> event=<MSH-10>`.
4. Ambil sampel pesan untuk mapping worker (tugas 6): `payload_raw` berisi data pasien, jadi hanya dengan simulator
   pasien/data sintetis.

Data di `ingest_events` belum masuk RME; worker yang memprosesnya belum dibangun (menunggu sampel vendor).

## Operasi

| Tugas | Perintah |
| --- | --- |
| Update | `git pull && docker compose up -d --build && $IC up -d --build` |
| Log | `$IC logs -f ingest` (pesan) / `$IC logs -f nginx` (koneksi TLS) |
| Ganti sertifikat | salin file baru ke `certs/`, lalu `$IC exec nginx nginx -s reload` |
| Ganti key | langkah 2, isi `INGEST_API_KEY`, lalu `$IC up -d` |
| Hentikan | `$IC down` (aplikasi tidak terpengaruh) |

Log tidak pernah berisi isi pesan (data pasien); hanya koneksi, IP, `source_ref`, dan MSH-10.
