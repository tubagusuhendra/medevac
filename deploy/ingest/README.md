# Deploy Gateway Contec di server staging

Gateway menerima HL7 (MLLP, tanpa enkripsi) dari monitor Contec, memeriksa IP kapal dan ID monitor, membalas ACK,
menyimpan pesan di antrean lokal, lalu meneruskannya ke API. Spesifikasi: `docs/specs/GATEWAY_CONTEC.md`.
Panduan ini untuk **server staging yang sudah menjalankan aplikasi** (`deploy/README.md`) di `/opt/medevac`.
Hanya data sintetis (CLAUDE.md aturan 13).

```
monitor (kapal) ──MLLP :2575──> gateway ──HTTP + token──> api ──> db
                  stack medsa-ingest (folder ini)   stack medevac (root repo)
                  network medsa_ingest_net (hanya api + gateway)
```

Gateway tidak punya akses DB. Satu-satunya port publik: `INGEST_MLLP_PORT` (default 2575), yang **harus** dibatasi
firewall ke IP publik kapal (spec A2). Pesan HL7 lewat internet tanpa enkripsi: butuh persetujuan tim keamanan
Pertamina sebelum dipakai dengan data nyata (spec, pertanyaan terbuka 6).

Semua perintah dijalankan di server dari `/opt/medevac`. Singkatan:

```bash
cd /opt/medevac
IC="docker compose -f deploy/ingest/docker-compose.yml --env-file deploy/ingest/.env"
```

## 1. Update aplikasi

```bash
git fetch && git switch feat/ingest-gateway && git pull
docker compose up -d --build        # migrasi 015 + api ikut network medsa_ingest_net
docker compose restart web          # sekali, untuk image web lama (sebelum perbaikan resolver)
docker compose ps                   # api healthy
```

Server yang pernah menjalankan versi gateway sebelumnya (TLS, `ingest_events` mentah) harus mengulang migrasi 015
**sekali**, karena skemanya berubah. Hanya menghapus data `ingest_events` sintetis:

```bash
docker compose run --rm api alembic downgrade 014
docker compose run --rm api alembic upgrade head
$IC down                            # stack gateway lama (nginx + ingest), bila ada
```

## 2. Data registrasi (kapal, IP, monitor)

Gateway hanya menerima pesan dari IP kapal yang terdaftar dan monitor yang terdaftar (spec A3, A4). Layar Admin
"Integrasi perangkat" belum ada; untuk staging isi lewat seed:

```bash
bash deploy/seed.sh                 # aman diulang: mengisi gateway_vessels, IP, dan gateway_devices
```

Hasilnya: kapal `VSL-00N` mendapat IP contoh `203.0.113.4N`, monitor `VSL-00N-MONITOR` terdaftar di kapalnya.

Untuk uji dari laptop atau kapal sungguhan, tambahkan **IP publik pengirim** ke salah satu kapal:

```bash
curl -4 -s ifconfig.me; echo        # jalankan di LAPTOP/lokasi pengirim, bukan di server
bash deploy/psql.sh -c "INSERT INTO gateway_vessel_ips (ip, vessel_id) SELECT '<IP-PENGIRIM>', id FROM vessels WHERE code = 'VSL-003'"
```

Satu IP hanya boleh milik satu kapal. Monitor yang boleh mengirim dari IP itu: monitor yang terpasang di kapal
tersebut (`VSL-003-MONITOR`).

## 3. Token gateway

Gateway memakai token yang sama dengan `GATEWAY_API_KEY_SHA256` di `.env` aplikasi (di sana hanya SHA-256-nya).
Buat pasangan baru bila token asli tidak tersimpan:

```bash
KEY=$(openssl rand -hex 32)
sed -i "s|^GATEWAY_API_KEY_SHA256=.*|GATEWAY_API_KEY_SHA256=$(printf %s "$KEY" | sha256sum | cut -d' ' -f1)|" .env
docker compose up -d api worker
echo "$KEY"                         # dipakai di langkah 4
```

Nilai `GATEWAY_API_KEY_SHA256` (hash) dan `INGEST_API_KEY` (token asli) memang berbeda.

## 4. Konfigurasi `deploy/ingest/.env`

```bash
cp deploy/ingest/.env.example deploy/ingest/.env
chmod 600 deploy/ingest/.env
nano deploy/ingest/.env             # INGEST_API_KEY = token dari langkah 3
```

| Variabel | Staging |
| --- | --- |
| `INGEST_API_KEY` | token dari langkah 3 |
| `INGEST_API_URL` | `http://api:8000` (biarkan) |
| `INGEST_MLLP_PORT` | `2575`, atau port yang disepakati dengan tim jaringan |

Sisanya biarkan default.

## 5. Firewall

Buka port hanya untuk IP kapal (dan IP uji). Docker mem-publish port **melewati ufw**, jadi batasi di firewall panel
provider (Security Group), bukan ufw:

| Aturan | Isi |
| --- | --- |
| Protokol / port | TCP `2575` |
| Sumber | IP publik kapal dan IP uji dari langkah 2, satu per satu (bukan `0.0.0.0/0`) |

Gateway juga menolak IP yang tidak terdaftar (koneksi langsung ditutup), tapi firewall tetap wajib.

## 6. Jalankan

```bash
$IC up -d --build
$IC ps                              # gateway Up (healthy), port 0.0.0.0:2575->2575
$IC logs --tail 20 gateway          # event LISTENING, tanpa REGISTRY_REFRESH_FAILED
```

`healthy` berarti port terbuka dan API terjangkau.

## 7. Verifikasi

Dari **laptop** yang IP publiknya sudah didaftarkan di langkah 2 (butuh `uv` dan clone repo):

```bash
cd medevac-gateway
S="uv run python -m gateway.simulator --host 103-54-170-156.sslip.io --port 2575"
$S --device VSL-003-MONITOR --count 3 --resend   # 6 baris AA (3 pesan x 2 kiriman)
$S --device VSL-001-MONITOR                      # AR Perangkat tidak terdaftar untuk IP pengirim
$S --device CMS-TIDAK-ADA                        # AR Perangkat tidak terdaftar
$S --device VSL-003-MONITOR --no-msh10           # AE Pesan tidak memiliki MSH-10
```

Di server:

```bash
bash deploy/psql.sh -c "select d.external_id, e.source_event_id, host(e.sender_ip), (select count(*) from monitor_readings r where r.ingest_event_id = e.id) as nilai from ingest_events e join devices d on d.id = e.device_id order by e.received_at desc limit 5"
```

Hasil yang benar: 3 baris (kiriman ulang tidak menambah baris), `sender_ip` = IP publik laptop.

`nilai` = 0 itu normal sejak migrasi 019: simulator mengirim kode LOINC contoh (`8867-4` dst.), dan pemetaan
LOINC itu sudah dihapus karena monitor Contec tidak pernah mengirimnya. Kode simulator tercatat sebagai kode
tak dikenal di Tinjauan. Untuk melihat `nilai` = 6, petakan dulu keenam kode simulator di tab Kode parameter
(lalu hapus lagi setelah uji, supaya kode Contec asli bisa dipetakan ke parameter yang sama).

| Gejala di simulator | Arti |
| --- | --- |
| `AA` | Diterima dan tersimpan di antrean; masuk DB beberapa detik kemudian |
| `AR Perangkat tidak terdaftar untuk IP pengirim` | Monitor terdaftar di kapal lain dari IP ini |
| `AR Perangkat tidak terdaftar` | MSH-4 tidak ada di registry |
| `AR Batas frekuensi pesan terlampaui` | Lebih dari `max_msg_per_min` per menit |
| `AE ...` | Pesan rusak, bukan ORU^R01, atau tanpa MSH-10 |
| `closed` tanpa ACK | IP pengirim tidak terdaftar, atau pesan > `INGEST_MAX_MESSAGE_BYTES` |
| Timeout | Port belum dibuka di firewall provider |

`AA` tapi baris tidak muncul di DB: lihat `$IC logs gateway`.

| Event di log | Arti dan perbaikan |
| --- | --- |
| `DELIVERY_RETRY` `HTTPError:401` | Token salah: ulangi langkah 3-4, lalu `$IC up -d` |
| `DELIVERY_RETRY` `URLError` | API mati atau tidak satu network: `docker compose up -d` di root |
| `DELIVERY_REJECTED` `HTTPError:422` | API menolak isi (mis. monitor tidak terpasang di kapal itu pada waktu ukur); tidak dikirim ulang |
| `REGISTRY_REFRESH_FAILED` | Gateway tidak bisa mengambil registry; pakai salinan terakhir di volume |
| `UNKNOWN_SENDER_IP` | Koneksi dari IP yang tidak terdaftar (langkah 2) |
| `CLOCK_SKEW` | Jam monitor berbeda > 5 menit dari server (GW-10) |

Pesan yang `AA` tidak hilang walaupun API mati atau gateway restart: tersimpan di volume `gatewaydata` dan dikirim
ulang otomatis.

## 8. Uji monitor Contec asli

1. Daftarkan IP publik kapal/lokasi uji (langkah 2) dan buka firewall untuk IP itu (langkah 5).
2. Daftarkan monitornya: `devices.external_id` harus sama persis dengan isi MSH-4 yang dikirim monitor, lalu
   `gateway_devices` dan `device_assignments` ke kapal itu. `TODO(VENDOR)`: isi MSH-4 Contec.
3. Di menu jaringan monitor: IP server HL7 = IP publik server, port = `INGEST_MLLP_PORT`. Jangan isi identitas pasien
   di monitor.
4. Pantau `$IC logs -f gateway`: tiap pesan muncul `ACCEPTED` lalu `DELIVERED`.
5. Kode parameter Contec yang belum dipetakan tercatat di Tinjauan data perangkat; petakan langsung dari
   panel detail baris (satu kode Contec per parameter MEDSA). Daftar kode resmi menunggu dokumen HL7 Contec.

## Operasi

| Tugas | Perintah |
| --- | --- |
| Update | `git pull && docker compose up -d --build && $IC up -d --build` |
| Log | `$IC logs -f gateway` |
| Antrean belum terkirim | `$IC exec gateway python -c "from gateway.store import Store; s=Store('/data/queue.sqlite3'); print({k: s.count(k) for k in ('PENDING','DELIVERED','FAILED','UNKNOWN_DEVICE')})"` |
| Ganti token | langkah 3-4, lalu `$IC up -d` |
| Hentikan | `$IC down` (antrean tetap di volume; `down -v` menghapusnya) |

Log tidak pernah berisi isi pesan HL7 atau nilai vital; hanya event, IP, ID monitor, dan MSH-10.

## Setelah update ke G7 (Assessment)

`.env` aplikasi butuh variabel baru (compose memberi default 300 bila kosong):

```bash
grep -q '^MONITOR_STALE_AFTER_SECONDS=' .env || echo 'MONITOR_STALE_AFTER_SECONDS=300' >> .env
docker compose up -d --build
```

Cek di aplikasi: login Site Medic kapal pengirim, buka kasus yang sudah dikirim. Kartu "Tanda vital dari monitor" menampilkan
pratinjau, lalu "Konfirmasi monitor terpasang pada pasien", lalu "Simpan vital ke assessment".
