# How-to: lampiran kasus (MinIO)

Tiket P1.02 (`docs/NEXT_TICKETS.md`). Site Medic dan Alarm Center mengunggah foto, video, dan dokumen ke kasus.
File disimpan di MinIO (bucket privat), metadata + checksum di tabel `attachments`. Browser tidak pernah bicara
langsung ke MinIO: unggah dan unduh selalu lewat API yang mengecek hak akses lebih dulu.

```
Browser ──multipart──> API (cek role + kapal + status, cek isi file, SHA-256) ──> MinIO (bucket privat)
                         └─ 1 transaksi: attachments + case_events + work log + audit + outbox
```

## 1. Menjalankan di laptop (dev)

Prasyarat: Podman atau Docker. **Image resmi `minio/minio` sudah tidak tersedia** (MinIO berhenti merilis image
komunitas sejak Okt 2025 dan menghapusnya dari Docker Hub/Quay). Pakai build Chainguard yang dibangun dari source:
`cgr.dev/chainguard/minio`.

1. Tambah ke `medevac-backend/.env` (template di `.env.example`). Isi `S3_SECRET_KEY` dengan string acak
   (mis. `openssl rand -hex 24`), jangan pakai contoh dari dokumen:

   ```
   S3_ENDPOINT=127.0.0.1:9000
   S3_ACCESS_KEY=medevac-dev
   S3_SECRET_KEY=<acak>
   S3_BUCKET=medevac-attachments
   S3_SECURE=false
   TEST_S3_BUCKET=medevac-attachments-test
   ATTACHMENT_MAX_BYTES_PHOTO=15000000
   ATTACHMENT_MAX_BYTES_VIDEO=200000000
   ATTACHMENT_MAX_BYTES_DOCUMENT=20000000
   ATTACHMENT_MAX_PER_CASE=30
   ```

2. Jalankan MinIO, hanya di `127.0.0.1` (ganti `podman` dengan `docker` bila perlu):

   ```bash
   cd medevac-backend
   set -a; . ./.env; set +a
   podman run -d --name medevac-minio \
     -p 127.0.0.1:9000:9000 -p 127.0.0.1:9001:9001 \
     -e MINIO_ROOT_USER="$S3_ACCESS_KEY" -e MINIO_ROOT_PASSWORD="$S3_SECRET_KEY" \
     -v medevac-minio:/data \
     cgr.dev/chainguard/minio:latest server /data --console-address :9001
   curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:9000/minio/health/live   # 200
   ```

   macOS + Podman: bila `podman ps` gagal terhubung, jalankan `podman machine start` dulu.
   Hari berikutnya cukup `podman start medevac-minio`.

3. Migrasi: `make migrate` (menambah kolom `category`, `caption`, `event_at`; migrasi `012`).

4. Jalankan `make up` dan `npm run dev` seperti biasa. Bucket dibuat otomatis pada unggahan pertama.

Console MinIO (lihat isi bucket): http://127.0.0.1:9001, login dengan `S3_ACCESS_KEY` / `S3_SECRET_KEY`.
Hanya untuk admin infrastruktur; aplikasi tidak memakainya.

## 2. Test

- `cd medevac-backend && uv run pytest tests/api/test_attachments.py`: memakai `TEST_S3_BUCKET` (wajib beda dari
  `S3_BUCKET`), dikosongkan sebelum tiap test. Test di-skip bila `TEST_S3_BUCKET` tidak diisi.
- `make e2e`: backend E2E memakai `TEST_S3_BUCKET`; alur penuh mengunggah satu foto sintetis dan Alarm Center
  melihat thumbnail-nya.
- MinIO harus jalan untuk keduanya.

## 3. Produksi / staging (docker compose)

`docker-compose.yml` sudah berisi service `minio`:
- Tidak ada port yang dipublikasikan; hanya `api` yang menjangkaunya di jaringan `internal`.
- Data di volume `miniodata`. Masukkan volume ini ke backup bersama `pgdata` (DB dan file harus dipulihkan
  bersama; baris `attachments` tanpa file = lampiran rusak).
- nginx: `/v1/cases/{id}/attachments` menerima body sampai 210 MB tanpa buffer (`proxy_request_buffering off`);
  endpoint lain tetap 2 MB.

Langkah:

```bash
bash deploy/setup.sh      # server baru: membuat MINIO_ROOT_PASSWORD acak di .env
# server lama: tambahkan sendiri ke .env (lihat deploy/.env.example)
#   MINIO_ROOT_USER=medevac
#   MINIO_ROOT_PASSWORD=$(openssl rand -hex 24)
docker compose up -d --build
```

Console MinIO di staging/produksi: `https://minio.<domain>` lewat Caddy (produksi) atau `http://IP:9001` (staging),
langkah dan aturannya di `deploy/README.md` bagian "MinIO console". API S3 (9000) tetap tidak dipublikasikan.

Catatan produksi:
- Pin image ke digest, bukan `latest`: `docker compose pull minio && docker images --digests cgr.dev/chainguard/minio`,
  lalu tulis `image: cgr.dev/chainguard/minio@sha256:…`.
- Enkripsi at-rest: aktifkan auto-encryption MinIO (KMS) atau enkripsi disk/volume di host.
- Bila nanti memakai S3 lain (AWS S3, Ceph, RustFS, SeaweedFS), cukup ubah `S3_ENDPOINT`, `S3_ACCESS_KEY`,
  `S3_SECRET_KEY`, `S3_SECURE`; kode memakai protokol S3 standar.

## 4. Aturan yang berlaku

| | Site Medic | Alarm Center | Dokter | PJ Klinik | Admin | Viewer |
| --- | --- | --- | --- | --- | --- | --- |
| Lihat + unduh | kasus kapalnya | kasus dalam cakupan | kasus yang ditugaskan | ya | **tidak** | **tidak** |
| Unggah | selama kasus bisa ia edit (draft / Pending Information) | setelah claim, sampai Closed | tidak | tidak | tidak | tidak |
| Hapus | file miliknya, selama masih boleh unggah | idem | — | — | — | — |

- Jenis file dicek dari **isi** (magic bytes), bukan nama/ekstensi: foto JPEG/PNG/WebP/HEIC, video MP4/MOV,
  dokumen PDF. Isi tidak cocok dengan kategori: 422 `ATTACHMENT_TYPE_NOT_ALLOWED`.
- Batas default (config, `TODO(SOP)` Q7): foto 15 MB, video 200 MB, dokumen 20 MB, 30 lampiran aktif per kasus.
  Kode: 413 `ATTACHMENT_TOO_LARGE`, 422 `ATTACHMENT_LIMIT_REACHED`, 422 `CASE_LOCKED`.
- Hapus = soft delete (`deleted_at/by`); objek di MinIO tetap sampai ada aturan retensi.
- Setiap unggah, hapus, dan **unduh** tercatat di `audit_events` (tanpa isi file).
- Unduhan dikirim sebagai `attachment` dengan `X-Content-Type-Options: nosniff` dan CSP `default-src 'none'`,
  jadi file berbahaya tidak dirender sebagai halaman.

## 5. API

| Method | Path | Keterangan |
| --- | --- | --- |
| `GET` | `/v1/cases/{id}/attachments` | Metadata, terbaru dulu |
| `POST` | `/v1/cases/{id}/attachments` | `multipart/form-data`: `file`, `category` (`PHOTO`/`VIDEO`/`DOCUMENT`), `caption?`, `event_at?` |
| `GET` | `/v1/cases/{id}/attachments/{att_id}/content` | Isi file (bukan JSON) |
| `DELETE` | `/v1/cases/{id}/attachments/{att_id}` | Soft delete oleh pengunggah |

Contoh dengan curl (token dari login):

```bash
curl -H "Authorization: Bearer $TOKEN" -F category=PHOTO -F file=@foto.jpg \
  http://localhost:8000/v1/cases/$CASE_ID/attachments
```

## 6. Di mana kodenya

| Bagian | File |
| --- | --- |
| Migrasi | `medevac-backend/migrations/versions/012_attachments_category.py` |
| Klien storage | `medevac-backend/app/core/storage.py` |
| Aturan + transaksi | `medevac-backend/app/services/attachment_service.py` |
| Endpoint | `medevac-backend/app/api/v1/attachments.py` |
| Test | `medevac-backend/tests/api/test_attachments.py` |
| UI | `medevac-frontend/src/features/cases/Attachments.tsx` (Site Medic, tab Assessment Alarm Center + Doctor) |

## 7. Batasan yang disengaja (lihat komentar `ponytail:` di kode)

- File dibaca ke memori saat unggah (maks = batas video). Bila video lebih besar atau banyak unggahan paralel:
  tulis ke file sementara atau pindah ke presigned PUT + verifikasi checksum.
- Belum ada progres persen, hanya "Mengunggah…" + Batal per file (fetch tidak memberi progres unggah).
  Bila koneksi kapal sering putus untuk video besar: unggahan resumable (multipart S3 / tus).
- Belum ada antivirus. Bila diwajibkan Pertamina: scan ClamAV sebelum baris disimpan.
- Bukti serah terima RS (MED-09) belum memakai lampiran ini.
