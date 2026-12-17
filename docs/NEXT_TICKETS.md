# Next tickets dan requirement (setelah HANDOFF §8)

Disusun 5 Des 2026 dari sisa pekerjaan di `STATUS.md`, `TECHNICAL.md`, dan `REQUIREMENTS.md` §14.
ID baru memakai awalan `P1.xx`. Status: **Siap** = bisa dikerjakan sekarang, **K** = tertahan keputusan (lihat bagian A).

Urutan terbaru (9 Des) ada di `docs/STATUS.md` "Implementasi berikutnya". P1.02, P1.14 dan P1.17 selesai, P1.09 (CI) sebagian; status per 15 Des di `docs/STATUS.md`; perekaman vital (VR-00..14) dibangun di `feat/vital-recording`, sisa VR-15 (UAT) dan VR-16 (ERD/mockup), lihat `docs/specs/VITAL_RECORDING.md`.
Sebelum go-live produksi wajib: P1.15 (backup lengkap); P1.14, P1.16 dan P1.17 sudah selesai.

---

## A. Keputusan yang dibutuhkan (bukan wewenang programmer)

Jawaban dicatat di `REQUIREMENTS.md` §14, lalu tiket terkait dibuka.

| # | Pertanyaan | Pihak | Default sementara | Menahan |
| --- | --- | --- | --- | --- |
| Q1 | Target SLA per tahap dan per prioritas (P1–P4): Response, Review, Decision, Evac, Handover. Apakah Pending Information menjeda timer? | Tim operasi + Pertamina | Angka di FE `SLA_MIN` 30/15/30/60/120 menit, sama untuk semua prioritas | P1.04, P1.05 |
| Q2 | Ambang GPS: setelah berapa menit posisi kapal dianggap "Data Lama", kapan "Belum Ada Data" | Tim operasi | Belum ada | P1.07 |
| Q3 | Formulir klinis: isian wajib per formulir (termasuk SAMPLE), siapa menyetujui versi (PJ Klinik), alur DRAFT → ACTIVE → RETIRED | PJ Klinik | Satu template seed | P1.08 |
| Q4 | Koreksi keputusan klinis setelah dikirim: siapa boleh membuat addendum (dokter yang sama saja, atau dokter lain/PJ Klinik), alasan wajib? | PJ Klinik | Dokter yang sama, alasan wajib | P1.03 |
| Q5 | Siapa boleh membuka ulang kasus Closed (REOPEN) | Tim operasi | Alarm Center saja; tidak ada tombol di UI | — |
| Q6 | Hapus kasus hanya untuk draft yang belum pernah dikirim? | Tim operasi | Ya (`TODO(SOP)` di kode) | — |
| Q7 | Lampiran: batas ukuran per jenis, tipe file yang diizinkan, lama penyimpanan (retensi), siapa boleh mengunduh | Pertamina + PJ Klinik | Lihat P1.02 §Default | P1.02 (default bisa dipakai dulu) |
| Q8 | Snapshot vital manual di Alarm Center dan Doctor: dihapus juga seperti di Site Medic? | Produk | Tetap tampil (read-only) | P1.13 |
| Q9 | Export/import master: siapa? | Pertamina | **Diputuskan: Admin Sistem saja** | P1.14 |
| Q10 | Format file export/import | Tim operasi | **Diputuskan: `.xlsx`** | P1.14 |
| Q11 | Data awal produksi | Tim operasi + Pertamina | **Diputuskan: template unduhan aplikasi** | P1.14 |
| Q12 | Password pengguna baru dari impor | Pertamina | **Diputuskan: password default (config), wajib ganti sendiri saat login pertama** | P1.14 |
| Q13 | Persetujuan orang kedua sebelum impor | Pertamina | **Diputuskan: tidak perlu** | P1.14 |

---

## B. Tiket

### P1.01 Pecah branch dan buka PR — Siap

`feat/design-handoff` berisi ±80 commit campuran backend + frontend (CLAUDE.md alur kerja §5).

- `be/web-flow`: hanya `medevac-backend/` (+ docs). Termasuk migrasi `010`, `011`.
- `fe/web-flow`: hanya `medevac-frontend/` (+ `openapi.json`, `schema.d.ts`). Dibuka setelah PR backend di-merge.
- Selesai bila: dua PR, CI/`make lint` + `make test` hijau di masing-masing, `make e2e` hijau setelah keduanya di-merge.

### P1.02 Lampiran kasus di object storage (MinIO) — **Selesai** (lihat `docs/HOWTO_ATTACHMENTS.md`)

Sumber: REQUIREMENTS SM-31, ROLE-08, §13.6; Rancangan Teknis (lampiran di object storage dengan klasifikasi, checksum, otorisasi sebelum unduh); HANDOFF §6.2 Attachments (sekarang tombol nonaktif).

**Tujuan.** Site Medic mengunggah foto, video, dan dokumen ke kasus dari lapangan. Alarm Center dan dokter yang ditugaskan bisa melihat dan mengunduhnya. File tidak pernah bisa diakses tanpa cek hak akses di backend.

**Storage.** MinIO (S3-compatible), bucket privat, tanpa akses publik.
- `docker-compose.yml`: service `minio` (+ volume, healthcheck) di jaringan `internal`, tidak diekspos ke luar. Console MinIO hanya untuk admin infrastruktur.
- Config baru di `.env` (tanpa default di kode, CLAUDE.md aturan 6): `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_SECURE`, `ATTACHMENT_MAX_BYTES_PHOTO|VIDEO|DOCUMENT`.
- Dependency baru: SDK `minio` (Python). Satu-satunya tambahan; tidak perlu boto3.
- Enkripsi at-rest: SSE di MinIO (KMS/auto-encryption) di produksi. Dev/staging boleh tanpa.
- Test integrasi memakai bucket terpisah (`S3_BUCKET` test) yang dikosongkan tiap run, sama seperti `TEST_DATABASE_URL`.

**Data.** Tabel `attachments` sudah ada di migrasi `001` (file_name, content_type, size_bytes, sha256, storage_key, uploaded_by, deleted_at/by). Migrasi baru menambah:
- `category` text NOT NULL CHECK IN (`PHOTO`, `VIDEO`, `DOCUMENT`).
- `caption` text NULL (keterangan singkat, opsional).
- `event_at` timestamptz NULL (waktu foto/kejadian bila diisi) terpisah dari `created_at` (aturan 9).
- Index `(case_id, created_at)` untuk daftar per kasus.
- `storage_key` = `cases/<case_id>/<attachment_id>` (tanpa nama file asli; nama asli hanya di kolom `file_name`).

**API** (semua amplop `ApiResponse` kecuali unduhan file, aturan 16):

| Method | Path | Siapa | Keterangan |
| --- | --- | --- | --- |
| `GET` | `/v1/cases/{id}/attachments` | Pembaca kasus | Metadata saja, urut terbaru |
| `POST` | `/v1/cases/{id}/attachments` | Site Medic (kasus editable), Alarm Center (kasus belum Closed) | `multipart/form-data`: `file`, `category`, `caption?`, `event_at?`. 201 + metadata |
| `GET` | `/v1/cases/{id}/attachments/{att_id}/content` | Pembaca kasus (lihat hak akses) | Stream file, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`. Bukan amplop JSON |
| `DELETE` | `/v1/cases/{id}/attachments/{att_id}` | Pengunggah, selama kasus masih editable olehnya | Soft delete (`deleted_at/by`); objek di MinIO tetap sampai retensi |

**Alur unggah (via API, bukan presigned URL).**
1. Cek hak akses kasus (scope kapal + role + status) di service.
2. Stream body ke MinIO dengan batas ukuran per kategori; hitung SHA-256 saat streaming.
3. Cek tipe dari isi file (magic bytes), bukan dari ekstensi atau header klien. Tolak bila tidak cocok dengan `category`.
4. Simpan baris `attachments` + `case_events` (`ATTACHMENT_ADDED`) + work log + `audit_events` + outbox dalam satu transaksi (aturan 7). Bila commit DB gagal, hapus objek yang baru diunggah.
5. Balas metadata.

Alasan via API: hak akses, checksum, dan validasi tipe ada di satu tempat; MinIO tidak perlu diekspos ke internet/kapal. `ponytail:` bila video besar membebani API, ganti ke presigned PUT dengan verifikasi checksum setelah upload.

**Default yang dipakai sampai Q7 diputuskan** (semua dari config, `TODO(SOP)`):
- Foto: JPEG, PNG, HEIC/HEIF, WebP; maks 15 MB.
- Video: MP4, MOV; maks 200 MB.
- Dokumen: PDF; maks 20 MB.
- Maks 30 lampiran aktif per kasus.

**Hak akses** (dicek di backend, ROLE-08):
- Site Medic: unggah/lihat/unduh di kasus kapalnya; hapus hanya miliknya selama kasus editable.
- Alarm Center: lihat/unduh semua kasus dalam scope; unggah selama kasus belum Closed.
- Dokter: lihat/unduh hanya kasus dengan penugasan aktif atau yang pernah ia tangani.
- PJ Klinik: lihat/unduh (audit kelengkapan RME).
- Admin Sistem: **tidak** (isi RME, aturan 3). Viewer Pertamina: **tidak** (identitas pasien).
- Setiap unduhan tercatat `audit_events` (`ATTACHMENT_DOWNLOADED`, tanpa isi file).
- Kode error: `ATTACHMENT_TOO_LARGE` (413), `ATTACHMENT_TYPE_NOT_ALLOWED` (422), `ATTACHMENT_LIMIT_REACHED` (422), `CASE_LOCKED` (422), `FORBIDDEN_ROLE`/`NOT_FOUND`.

**Frontend.**
- Site Medic §6.2 Attachments: tombol Upload Foto/Video/Dokumen aktif (`<input type="file" accept=… capture>` agar ponsel bisa langsung memotret). Daftar lampiran: thumbnail foto, ikon video/PDF, nama, ukuran, pengunggah, waktu, tombol Hapus (bila boleh).
- Progres unggah per file, bisa batal; error per file dengan `request_id` (ErrorNotice).
- Koneksi kapal lambat/putus: unggahan gagal bisa diulang per file. `ponytail:` resumable upload (tus/multipart) bila unggahan video sering gagal di lapangan.
- Alarm Center tab Assessment dan Doctor tab Assessment: daftar lampiran yang sama (read-only + unduh).
- Final Report bagian Attachments: daftar nama file (tanpa embed isi).
- Preview foto di browser lewat endpoint `content` (blob URL), bukan URL MinIO langsung.

**Test.**
- API: unggah tiap kategori, terlalu besar (413), tipe palsu (ekstensi `.jpg` isi bukan gambar → 422), batas jumlah, checksum tersimpan benar, hak akses per role (Admin/Viewer 403, Site Medic kapal lain 404), soft delete, audit unduhan.
- Rollback: DB gagal setelah objek tersimpan → objek dihapus.
- FE: unggah dengan progres, error tampil dengan `request_id`, tombol Hapus hanya untuk pemilik.
- E2E: Site Medic unggah foto saat draft → Alarm Center melihat di tab Assessment.

**Selesai bila:** semua di atas hijau, OpenAPI punya contoh, `make gen-client` di-commit, `TECHNICAL.md` mendokumentasikan endpoint + config, `deploy/README.md` menjelaskan setup MinIO.

**Di luar tiket ini:** bukti serah terima RS (MED-09, pakai mekanisme yang sama nanti), antivirus scan (usulan: ClamAV sidecar bila Pertamina mewajibkan), retensi/penghapusan permanen (tunggu Q7).

### P1.03 Addendum keputusan klinis — Siap (default Q4)

CLAUDE.md aturan 10: catatan yang sudah dikirim tidak boleh diubah; koreksi lewat addendum dengan alasan.
- Sekarang `cases.clinical` dikunci trigger setelah `SUBMIT_CLINICAL`, tanpa jalan koreksi.
- Tambah `POST /v1/cases/{id}/clinical-addenda` (`changes`, `addendum_reason` wajib): versi baru tersimpan, versi lama tetap; `case_events` + audit.
- UI dokter: tombol "Buat addendum" pada Clinical Decision yang sudah dikirim; Alarm Center melihat versi terbaru + riwayat.
- Selesai bila: koreksi tanpa alasan ditolak (422 `REASON_REQUIRED`), versi lama tidak bisa diubah (trigger), test hak akses.

### P1.04 Aturan SLA dari database — K (Q1)

- Master `sla_rules` (tahap, prioritas, target menit, versi, berlaku sejak) + layar tab "Aturan SLA dan GPS".
- FE berhenti memakai konstanta `SLA_MIN`; target dibaca dari API.
- Bisa dibangun sebelum Q1 dengan nilai default yang sekarang, ditandai "menunggu SOP" di UI.

### P1.05 Reports lengkap — Siap sebagian (SLA tergantung P1.04)

- Backend mencatat waktu per tahap kasus (dari `case_events`): response, review, decision, evakuasi, handover.
- `/v1/reports`: rata-rata waktu per tahap, SLA Report (Tercapai/Terlambat/Tidak Berlaku), 6 KPI yang masih kosong.
- Export Excel: P1.16. Pagination dan pencarian: P1.17.

### P1.06 Audit Trail IP dan Device — Siap

- Isi kolom `ip` di `audit_events` dari request (perhatikan proxy: `X-Forwarded-For` hanya dari nginx terpercaya).
- Device: simpan ringkasan `User-Agent` (browser + OS), bukan string mentah panjang.
- Tampilkan di tab Audit Trail (kolom IP/Device sekarang "—").

### P1.07 Ambang GPS — K (Q2)

- Config ambang "Data Lama" / "Belum Ada Data" di tab "Aturan SLA dan GPS"; dipakai daftar kapal dan peta (MAP-02).

### P1.08 Formulir klinis berversi — K (Q3)

- Tab master "Formulir klinis": template JSON Schema berversi, status DRAFT/ACTIVE/RETIRED, persetujuan PJ Klinik (ADM-09).

### P1.09 CI — **Sebagian** (`.github/workflows/ci.yml`: lint + test backend/frontend + build docker; belum `make e2e`)

- GitHub Actions: `make lint`, `make test` (PostgreSQL 16 service), `make e2e` (Playwright chromium), artefak trace saat gagal.
- `.env` CI dibuat dari secret repo (key JWT uji), bukan file commit.

### P1.10 Reset data demo — Siap

- Endpoint Admin-only, aktif hanya bila config `APP_DEMO_MODE=true` (404 bila tidak): hapus kasus sintetis lalu `seed_cases`. Tombol di `/roles` dan `/admin` (sekarang nonaktif).

### P1.11 Sesi aktif per user — Siap

- `GET /v1/users/{id}/sessions` (dari `refresh_tokens` aktif: waktu login, IP, perangkat) + "Keluarkan dari semua perangkat" (naikkan `token_version`). Kartu "User sessions" di `/admin`.

### P1.12 Layar Kelengkapan RME (PJ Klinik) — Siap sebagian

- Menu PJ Klinik "Kelengkapan RME" (sekarang `soon`): daftar kasus Closed dengan catatan klinis belum lengkap/belum disahkan, riwayat addendum (butuh P1.03).

### P1.13 Snapshot vital di Alarm Center dan Doctor — K (Q8)

- Bila diputuskan ikut web: hapus kartu snapshot vital manual di AC tab Assessment dan Doctor tab Vital Sign & EKG; sisakan `DeviceTodo`.

### P1.14 Export / import master data — **Selesai** (branch `feat/data-export-import`; semua menu admin termasuk Integrasi perangkat, riwayat di menu Import)

Spec: `docs/specs/DATA_EXPORT_IMPORT.md` (requirement EXP-xx, IMP-xx, IE-xx).
- **Per menu**: tombol Export dan Import (+ Unduh template) di header setiap layar master (Kode operasional, Kapal, RS rujukan, Operator aset, Aset evakuasi, Perangkat, Pengguna, Jadwal dokter). Satu file `.xlsx` = satu menu beserta sheet anaknya (mis. kapal + kontak). Kunci alami, bukan UUID. Audit `EXPORT_MASTER`.
- Import dua langkah: validasi/pratinjau (Baru/Diubah/Tetap/Error per baris) → terapkan dalam satu transaksi. Upsert, **tidak pernah menghapus**, satu error = tidak ada yang diterapkan. Audit `IMPORT_MASTER` + per baris.
- Pengguna baru: password default dari `IMPORT_DEFAULT_PASSWORD` + `must_change_password`; sebelum ganti, semua endpoint lain 403 `PASSWORD_CHANGE_REQUIRED`. Termasuk endpoint ganti password sendiri `POST /v1/auth/password` dan layar "Ganti password".
- Tidak termasuk: kasus/event/audit/RME/lampiran (append-only, tidak bisa diimpor), password/token (tidak pernah diekspor).
- Selesai bila: round-trip export → import = 0 perubahan, transaksi gagal di tengah = DB tidak berubah, non-Admin 403, tidak ada kolom rahasia di file, file berbahaya (makro, zip bomb, formula) ditolak, tombol Export/Import + dialog pratinjau di semua menu master (`ResourceScreen`) + OpenAPI dengan contoh.

### P1.16 Export laporan — **Selesai** (branch `feat/report-export`, 15 Des) · **wajib sebelum go-live produksi**

Spec: `docs/specs/DATA_EXPORT_IMPORT.md` §6 (RX-xx).
- Sekarang tombol Export Excel di Reports hanya mencatat audit, tanpa file.
- Export `.xlsx` per laporan (Case, Evacuation, Referral, KPI) berisi semua baris sesuai filter + pencarian (maks 50.000), redaksi Viewer di query backend, audit `EXPORT_REPORT` dicatat backend saat file dibuat.
- Selesai bila: file Viewer tidak punya kolom identitas pasien, isi file = total di layar, audit berisi filter + jumlah + checksum.

### P1.17 Pagination dan pencarian Reports — **Selesai** (`feat/my-cases-paging`, `006615d`)

- Bug: laporan ikut menghitung draft belum dikirim + draft terhapus; tabel dipotong diam-diam di 1000 kasus; evakuasi/rujukan disaring setelah potongan.
- Cursor paging + total per tabel + "Muat lebih banyak", pencarian (no. case, nama pasien, site; Viewer hanya no. case), filter evakuasi/rujukan di SQL.

### P1.15 Backup dan restore lengkap (DB + lampiran) — **Selesai di skrip** (`deploy/backup.sh`, `deploy/restore.sh`, branch `chore/go-live`); sisa: tujuan luar server + uji di mesin lain (TI)

`deploy/backup.sh` sekarang hanya `pg_dump`; file lampiran di MinIO belum ikut, jadi restore menghasilkan metadata lampiran tanpa file.
- Backup bucket MinIO (`mc mirror` ke folder/remote terpisah) satu jadwal dengan `pg_dump`, plus retensi.
- Prosedur restore lengkap (DB + bucket) di `deploy/README.md`, diuji di mesin lain (UAT 10, ADM-15).
- Status backup terakhir di layar Admin (ADM-15) menyusul.

> **Vendor Contec:** pertanyaan siap kirim (16 butir, dengan fakta terukur dari staging) ada di `docs/PERTANYAAN_VENDOR_CONTEC.md`. Jawabannya menutup MON-09, 10, 11, 25, 26, 27, 29 dan pertanyaan terbuka 3 dan 4 di `docs/specs/GATEWAY_CONTEC.md`.

### Status integrasi Contec per 13 Des 2026 (baca ini dulu bila melanjutkan)

Branch `feat/gateway-vessel-monitor-setup` (20 commit di atas `feat/ingest-gateway`, semuanya sudah di-push). Migrasi baru: 016 (kolom `unmapped`), 017 (`monitor_waveforms`), 018 (index purge), 019 (hapus seed LOINC), 020 (index baca). Env baru opsional: `WAVEFORM_RETENTION_HOURS` (backend) dan `INGEST_IGNORE_DEVICE_OFFSET` (gateway). Deploy: `git pull && docker compose up -d --build`, lalu `cd deploy/ingest && docker compose up -d --build`.

**Prinsip:** data mentah (`monitor_readings`) dan rekam medis (`observations`) tidak diubah, diringkas, atau digabung demi performa. Optimasi hanya index/query di jalur baca atau penghapusan setelah retensi diputuskan. Grafik waveform selalu berlabel BELUM TERKALIBRASI sampai MON-09.

**Sudah jalan:** tab Kapal & monitor, Log kiriman monitor (cari, filter, detail, petakan sekaligus), hapus pemetaan, `INGEST_IGNORE_DEVICE_OFFSET` (monitor cap +0800 di kapal WIB), waveform 14 kanal (Pleth, RESP, ABP1-4 bernama; CH1/2/7/9-13 belum dikonfirmasi), Grafik vital live tanpa Mulai rekam (`/monitor-trend`), index baca (Live Monitor 268→22 ms, Log kiriman monitor 2,8 s→0,5 ms), laporan penolakan sekali per menit per monitor.

**Terbuka, urut prioritas (15 Des):** (1) MON-14/15/16 data gagal/terbatas tampil di Log kiriman monitor + kirim ulang; (2) MON-22 retensi `ingest_events`/`monitor_readings`, menunggu angka dari PJ Klinik dan Pertamina; (0) **deploy gateway untuk MON-27** (suhu tidak tersimpan sejak 14 Des); (3) MON-26 monitor demo; (4) MON-30 CI gateway; (5) hal yang menunggu vendor: MON-09, 10, 11, 29. MON-12, 13, 17, 23, 24, 25, 31 selesai.

**Tes lokal:** butuh `.env` dengan 5 setting wajib (MON-21). Backend: 335 lulus, 10 error `test_attachments` karena MinIO tidak jalan. Gateway: `test_mllp` lulus, `test_listener` butuh `sudo ifconfig lo0 alias 127.0.0.2` di macOS (MON-19). Frontend: 185 lulus.

### Integrasi monitor Contec (branch `feat/gateway-vessel-monitor-setup`) — sisa pekerjaan

Sudah selesai di branch ini: tab Kapal & monitor, Log kiriman monitor (cari, filter, detail, petakan sekaligus), hapus pemetaan, `INGEST_IGNORE_DEVICE_OFFSET`, waveform Pleth/RESP/ABP (MON-08), menu Monitor disembunyikan, riwayat perekaman dihapus dari panel.

| ID | Pekerjaan | Status | Catatan |
| --- | --- | --- | --- |
| MON-09 | Validasi waveform dengan monitor fisik: laju sampel (Hz) dan skala amplitudo per kanal, isi `sample_rate_hz` dan kalibrasi | **K** (vendor) | Dokumen `docs/contec data grafik.docx` langkah 9 wajib sebelum penggunaan klinis. Sampai itu, UI berlabel BELUM TERKALIBRASI dan tidak boleh dipakai untuk keputusan klinis |
| MON-10 | Nama lead ECG untuk kode ST 1, 2, 7, 9–13 | **K** (vendor) | Formatnya sudah sama (Base64, 8-bit) dan sudah digambar sebagai CH1, CH2, CH7, CH9–13, dilipat di "kanal lain, belum diberi nama". Setelah vendor menamai, ganti `label` dan `confirmed: true` di `CHANNELS` (frontend). Kode 1 dan 2 juga ada sebagai angka (1^HR, 2^PVC, tipe NM): hanya tipe ST yang gelombang |
| MON-11 | Isi daftar kode Contec lengkap (OBX-3 → parameter MEDSA) dari dokumen HL7 resmi | **K** (vendor, spec pertanyaan terbuka 3) | Pemetaan sekarang manual lewat Log kiriman monitor. Perlu juga: MEDSA hanya punya 7 parameter, NIBP mean (25), PR, EtCO2, CO, CI, T2 belum punya kode ukur |
| MON-12 | Pemetaan lama yang salah di server: kode **2** (PVC → HR) | **Selesai** (dikerjakan di server) | **Hapus kode 2** (tab Kode parameter → ⋯ → Hapus pemetaan): PVC adalah denyut ekstra, bukan nadi, dan nilai HR yang tersimpan ditentukan urutan OBX di pesan (terbukti di simulasi). Hari ini tidak merusak karena monitor mengirim nilai konstan. Sudah benar dan dibiarkan: 1 (HR), 17 (SPO2), 20 (RR), 21 (TEMP), 22/23 (T2/TD), 24/26 (NIBP). Kode 25 (NIBP_M) jangan dipetakan. Aturan 409 hanya mencegah pemetaan baru, bukan yang lama |
| MON-13 | Deploy dan verifikasi: pull, `docker compose up -d --build`, rebuild gateway, set `INGEST_IGNORE_DEVICE_OFFSET=true`, kirim ulang pesan `FAILED` | **Selesai** (dikerjakan di server) | Perintah ada di riwayat percakapan dan `deploy/ingest/README.md`; isi `.env` server dengan 5 setting yang kurang bila belum |
| MON-14 | Pesan yang kena batas pesan/menit (`RATE_LIMITED`) tidak muncul di Log kiriman monitor, hanya di log gateway | Siap | Lapor sebagai penolakan baru seperti `UNKNOWN_DEVICE` supaya data yang hilang terlihat |
| MON-15 | Pesan `FAILED` (422 dari API) tidak muncul di Log kiriman monitor | Siap | Gateway lapor ke `/v1/ingest/rejections` dengan `api_code` (sekarang hanya log) |
| MON-16 | Kirim ulang pesan `FAILED` dari UI/CLI, bukan SQL manual | Siap | Skrip kecil di gateway atau tombol di Log kiriman monitor |
| MON-17 | Retensi arsip HL7 mentah di gateway (`queue.sqlite3` 793 MB per 14 Des, ±580 MB/hari per monitor dengan 14 kanal) | **Selesai** (gateway, tanpa migrasi DB) | Baris `DELIVERED` lebih tua dari `INGEST_ARCHIVE_HOURS` (default 48) dihapus tiap 10 menit, batch 2000. `PENDING`, `FAILED`, `UNKNOWN_DEVICE` tidak pernah dihapus. File SQLite tidak mengecil tapi berhenti tumbuh (halaman bebas dipakai ulang), jadi ukurannya tertahan di ±1 GB. Mengecilkan file butuh `VACUUM` (mengunci dan butuh disk sebesar file): lakukan manual saat sepi bila perlu |
| MON-18 | Pengaturan zona waktu monitor per perangkat bila ada kapal WITA/WIT | Siap setelah MON-13 | `INGEST_IGNORE_DEVICE_OFFSET` memakai zona kapal; pastikan zona di Master data → Kapal benar |
| MON-19 | Tes `test_listener.py` gateway gagal di macOS (butuh alias `127.0.0.2`) dan `test_attachments.py` butuh MinIO | Siap | Dokumentasikan `sudo ifconfig lo0 alias 127.0.0.2` dan MinIO untuk tes lokal, atau bind ke `127.0.0.1` di tes |
| MON-20 | Replay riwayat waveform dan alarm teknis | Lanjutan | Langkah 8 dokumen; butuh keputusan retensi rekam medis (sekarang 24 jam, bukan RME) |
| MON-21 | `.env` backend lokal kurang 5 setting wajib | **Sebagian** (CI diperbaiki `08f1f87`; `.env` lokal tetap isi manual) | `VITAL_RECORDING_MIN_MINUTES`, `_MAX_MINUTES`, `_INTERVAL_SECONDS`, `MONITOR_STALE_AFTER_SECONDS`, `GATEWAY_API_KEY_SHA256` (dummy 64 nol boleh di lokal). `WAVEFORM_RETENTION_HOURS` opsional (default 24). Tanpa ini `make up` dan pytest gagal start |
| MON-22 | Retensi `ingest_events` + `monitor_readings` (tumbuh ±86.400 pesan/hari per monitor, ±6× itu untuk readings) | **Selesai di kode**, angka **K** (VITAL_RECORDING pertanyaan terbuka 7: PJ Klinik + Pertamina) | `MONITOR_RETENTION_DAYS` (default 0 = tidak menghapus). Rincian di bawah tabel |
| MON-23 | Monitor nonaktif yang masih mengirim mengisi `gateway_rejections` + `queue.sqlite3` per pesan | **Selesai** (gateway, tanpa migrasi) | Gateway kini menyimpan contoh HL7 dan melapor penolakan sekali per menit per monitor (`REPORT_EVERY_SEC`), bukan per pesan: maks. 1.440 baris/hari per monitor, bukan ±86.400. Tiap pesan tetap AR dan tetap tercatat di log gateway. Retensi `gateway_rejections` ikut MON-22 |
| MON-24 | `INGEST_TRUST_DEVICE_ID=true` melewati status kapal nonaktif | **Selesai** (registry memfilter `gateway_vessels.status = 'ACTIVE'`) | IP tak dikenal diselesaikan lewat MSH-4, dan registry monitor tidak memfilter status gateway kapal, jadi monitor di kapal nonaktif tetap diterima. Filter `gateway_vessels.status = 'ACTIVE'` di query registry perangkat |
| MON-25 | Catatan `SKIPPED` NIBP menumpuk: ±21.000–23.000 baris/hari berisi hasil tensi lama yang diulang monitor | **Selesai** (catatan SKIPPED hanya bila beda dari event sebelumnya perangkat) | Monitor mengulang pengukuran NIBP terakhir (waktu ukur 12 Des 10:23 UTC) di setiap pesan, backend melewatinya dengan benar (di luar masa pasang) tapi mencatat ulang di `ingest_events.unmapped` tiap pesan. Simpan catatan `SKIPPED` sekali per (monitor, kode, waktu ukur) saja. Hanya menyentuh detail penjelasan, bukan nilai atau rekam medis |
| MON-26 | Monitor di staging mengirim nilai konstan (HR 80, RR 20, SpO2 94, TEMP 36,5, T2 36,7, TD 0,2) | Cek (operasional) | Kemungkinan mode demo/simulator. Semua grafik tren akan berupa garis lurus dan tidak mewakili pasien. Pastikan sebelum UAT; ini bukan bug aplikasi |
| MON-27 | Satuan suhu rusak: monitor kirim `?` untuk `°C` (TEMP, T2, TD) | **Selesai di kode, belum deploy** (15 Des) | Pemetaan 21/22/23 = `°C`, monitor kirim `?`: gateway menolak beda satuan, suhu tidak tersimpan sejak 14 Des 03:49 UTC (layar: `36.5°C DATA LAMA`). Perbaikan: parser gateway (`mllp.py` `unit()`) menganggap `?`/U+FFFD = tanpa satuan, sehingga satuan pemetaan dipakai. Deploy: `cd deploy/ingest && docker compose up -d --build`. Suhu yang ditolak 14–15 Des tidak diproses ulang (ada di `unmapped`/arsip gateway, MON-16) |
| MON-28 | T2 dan TD tersimpan tapi tidak punya panel di Live Monitor, Tren vital, maupun Grafik vital, dan tidak punya rentang normal (`NORMAL`) | Siap setelah keputusan | Parameter T2/TD ditambah admin di Master data (grup MEASURE). Hanya HR, SpO2, NIBP, RR, TEMP yang digambar. Tentukan apakah perlu tampil. EtCO2 (kode 42) punya tile tapi belum ada kode MEASURE: perlu keputusan PJ Klinik sebelum masuk rekam medis |
| MON-29 | Lintas kanal ABP 16, 19, 20 berisi byte yang identik pada sampel yang dilihat | Cek (vendor) | Kemungkinan satu sinyal diulang ke tiga kanal. UI menggambar ketiganya. Konfirmasi ke vendor bersama MON-10 |
| MON-30 | CI tidak menjalankan lint maupun test untuk `medevac-gateway` | Siap | `.github/workflows/ci.yml` hanya backend dan frontend. `listener.py` masih punya 2 baris >100 karakter dari sebelum branch ini |
| MON-31 | Pencarian Log kiriman monitor memakai `ilike` tanpa escape `%`/`_`; total dihitung 2× `count(*)` tiap 15 detik | **Selesai** (escape `%`/`_` via `icontains(autoescape=True)`) | Parameter di-bind (aman), hasil cari bisa lebih longgar. `count(*)` 7,6 ms pada 86.400 baris; perlu dilihat lagi bila `ingest_events` mencapai jutaan baris (bergantung MON-22) |
| MON-32 | Pertumbuhan `monitor_waveforms` dengan 14 kanal | Pantau | Terukur di server: 427 byte/baris, 1 paket/detik/kanal. Batas atas ±516 MB tertahan di retensi 24 jam bila monitor menyala terus. Sudah ada index `received_at` (018). Tinjau `WAVEFORM_RETENTION_HOURS` bila disk terbatas |

#### Prinsip optimasi data monitor (diputuskan 13 Des)

Data mentah (`monitor_readings`) dan rekam medis (`observations`) **tidak diubah, diringkas, atau digabung** demi performa. Optimasi hanya boleh: (1) index/query di jalur baca, (2) penghapusan setelah retensi diputuskan (MON-22), (3) memperkecil data sekunder yang bukan bahan grafik. Usulan "satu `ingest_events` per menit" **ditolak**: baris itu = bukti satu pesan diterima, dan `monitor_readings` menunjuk ke sana.

Terukur pada 1 hari satu monitor (86.400 pesan, 172.800 readings): nilai terakhir per parameter 268 ms → 22 ms, Log kiriman monitor 200 pesan terbaru 2.816 ms → 0,5 ms (migrasi 020). Memperkecil detail `unmapped` per baris hanya menghemat ±31% dan membuat Log kiriman monitor tidak konsisten, jadi tidak dikerjakan.

#### MON-22 Retensi data monitor (rincian)

Masalah: `ingest_events` (1 baris/pesan) dan `monitor_readings` (1 baris/nilai) tidak pernah dihapus, dan `monitor_readings` dilindungi trigger append-only. Staging per 13 Des: sudah >86.000 pesan. `monitor_waveforms` sudah punya retensi 24 jam, arsip HL7 gateway belum (MON-17).

Keputusan yang dibutuhkan (bukan programmer): berapa hari `monitor_readings` mentah disimpan di luar RME; apakah `ingest_events` boleh ikut terhapus. Usulan sementara: 30 hari, ikut terhapus (penolakan tetap di `gateway_rejections`).

**Dikerjakan (16 Des, branch `chore/go-live`):** migrasi `023` (fungsi `forbid_mutation_except_retention()` khusus `monitor_readings`: UPDATE tetap ditolak, DELETE hanya bila `medevac.retention = 'on'`; tabel append-only lain tidak berubah; index `received_at`, `observations.monitor_reading_id`, `monitor_waveforms.ingest_event_id`). Job `purge_monitor_data()` di worker tiap tick, batch 10.000 baris per tabel: readings yang tidak dirujuk `observations`, lalu `ingest_events` tanpa reading/waveform, lalu `gateway_rejections`. Log hanya jumlah. Test di `test_monitor_feed.py`. Tinggal: isi `MONITOR_RETENTION_DAYS` di `.env` server setelah angka diputuskan.

Rencana semula:
- Setting `MONITOR_RETENTION_DAYS` (default aman, mis. 30), diteruskan lewat `docker-compose.yml` dan `.env.example`.
- Job di worker, sama pola dengan `purge_waveforms`: hapus `monitor_readings` lebih tua dari N hari **kecuali** yang dirujuk `observations.monitor_reading_id` (rekam medis tidak boleh kehilangan asal-usul), lalu `ingest_events` yang tidak punya reading/waveform lagi.
- Hapus bertahap (batch ±10.000 baris per tick) supaya tidak mengunci tabel.
- Migrasi: trigger append-only tetap menolak `UPDATE`; `DELETE` hanya untuk job retensi (mis. `SET LOCAL medevac.retention = 'on'` dicek di `forbid_mutation`). Index `received_at` di kedua tabel.
- Bila volume masih berat setelah batch: partisi bulanan (`PARTITION BY RANGE (received_at)`) agar retensi = `DROP PARTITION`.
- Selesai bila: data lebih tua dari N hari hilang kecuali yang dipakai `observations`; test membuktikan observation tetap utuh; worker log hanya jumlah (rule 5).

---

## C. Catatan teknis untuk semua tiket

- Aturan CLAUDE.md tetap berlaku: aksi status lewat service + state machine dalam satu transaksi, event append-only, `event_at` terpisah dari `entered_at`, error `AppError` dengan kode stabil, endpoint baru dengan `response_model` + contoh + test otorisasi, `make gen-client` setelah ubah API.
- Hanya data sintetis di dev/staging, termasuk file lampiran contoh.
