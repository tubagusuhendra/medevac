# Spesifikasi: Gateway Contec ke MEDSA

Spesifikasi Gateway Contec ke MEDSA (11 Des 2026), dikonversi dari docx (docx asli dihapus; versi di git `f3531cc`). Spesifikasi gateway terbaru; bila bertentangan dengan `docs/INGEST_GATEWAY.md`, dokumen ini yang berlaku.

Monitor Contec di kapal mengirim HL7 langsung ke **Gateway MEDSA di server**, tanpa VPN. Gateway memeriksa asal pesan, membalas ACK, lalu meneruskan data ke MEDSA. Data baru masuk rekam medis setelah Site Medic menautkan monitor ke pasien di layar Assessment.

## Ringkasan keputusan dan prasyarat

| Keputusan | Isi |
| --- | --- |
| Jalur | Monitor Contec → internet kapal (satelit) → Gateway MEDSA di server → MEDSA ingest API → database |
| Tanpa VPN | Gateway mengenali kapal dari **IP publik statis kapal** dan mengenali monitor dari **ID perangkat di header HL7** (MSH-4) |
| Autentikasi | Contec tidak bisa login. Pengamannya: firewall server (hanya IP kapal), kecocokan IP kapal dengan ID perangkat, dan token khusus untuk gateway saat meneruskan ke MEDSA |
| Protokol monitor ke gateway | HL7 v2 (ORU^R01) dalam bingkai MLLP lewat TCP, tanpa enkripsi |
| Protokol gateway ke MEDSA | HTTPS JSON di jaringan internal server, dengan token gateway |
| Data ke rekam medis | Melalui staging (monitor_readings), lalu ke observations setelah Site Medic mengonfirmasi sesi monitor |

**Prasyarat yang wajib dipastikan sebelum pengembangan:**

- Setiap kapal punya **IP publik statis** dari penyedia satelit (bukan IP dinamis atau CGNAT).
- Jaringan kapal mengizinkan monitor keluar ke IP dan port gateway.
- Dokumen HL7 resmi Contec untuk model yang dipakai: versi HL7, kode parameter, isi MSH-4, dan apakah monitor menunggu ACK.
- Firmware monitor **belum** dipasang patch Contec yang mematikan fungsi jaringan.
- Persetujuan tim keamanan Pertamina atas pengiriman HL7 tanpa enkripsi lewat internet.

Semua contoh data di dokumen ini adalah **data sintetis**. Kode parameter memakai LOINC sebagai ilustrasi; kode Contec yang sebenarnya diambil dari dokumen vendor.

## Arsitektur

| Komponen | Lokasi | Tugas |
| --- | --- | --- |
| Monitor Contec | Kapal, LAN medis | Mengukur vital, mengirim HL7 ke IP dan port gateway |
| Router satelit kapal | Kapal | Meneruskan ke internet dengan IP publik statis kapal; firewall kapal hanya mengizinkan monitor ke IP gateway |
| Firewall server | Server MEDSA | Port HL7 hanya menerima dari IP publik kelima kapal |
| Gateway MEDSA | Server MEDSA | Menerima MLLP, validasi, ACK, antrean, arsip pesan mentah, meneruskan ke ingest API |
| MEDSA ingest API | Server MEDSA (internal) | Dedup, cocokkan perangkat ke kapal, simpan staging |
| Aplikasi MEDSA | Server dan ponsel Site Medic | Konfirmasi sesi monitor, tampilkan vital, simpan ke assessment |

![Arsitektur gateway Contec ke MEDSA](img/gateway-contec-1.png)

## Data registrasi gateway

Admin Sistem mengisi data ini di menu Integrasi perangkat sebelum monitor dipakai. Gateway membacanya untuk memutuskan pesan diterima atau ditolak.

### gateway_vessels (IP kapal)

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| vessel_code | text PK, FK → vessels.code | Kode kapal |
| allowed_public_ips | inet[] | IP publik statis kapal (bisa lebih dari satu, misalnya cadangan) |
| timezone | text | Zona waktu jam monitor, untuk konversi ke UTC |
| status | text | AKTIF / NONAKTIF |

| vessel_code | allowed_public_ips | timezone | status |
| --- | --- | --- | --- |
| VSL-001 | 203.0.113.41 | Asia/Jakarta | AKTIF |
| VSL-002 | 203.0.113.42 | Asia/Jakarta | AKTIF |
| VSL-003 | 203.0.113.45, 203.0.113.46 | Asia/Jakarta | AKTIF |
| VSL-004 | 203.0.113.47 | Asia/Makassar | AKTIF |
| VSL-005 | 203.0.113.48 | Asia/Makassar | NONAKTIF |

### gateway_devices (monitor)

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| device_external_id | text PK | ID monitor seperti yang dikirim di MSH-4 |
| device_id | uuid FK → devices.id | Perangkat di master MEDSA |
| vessel_code | text FK | Kapal tempat monitor dipasang saat ini |
| model | text | Model monitor |
| max_msg_per_min | int | Batas kiriman per menit |
| status | text | AKTIF / NONAKTIF |

| device_external_id | vessel_code | model | max_msg_per_min | status |
| --- | --- | --- | --- | --- |
| CMS-7Q2281 | VSL-003 | CMS8000 | 120 | AKTIF |
| CMS-7Q2290 | VSL-001 | CMS8000 | 120 | AKTIF |

Perpindahan monitor ke kapal lain tetap dicatat di device_assignments (riwayat pemasangan); gateway_devices.vessel_code hanya menyimpan posisi saat ini untuk pengecekan cepat.

### measure_code_map (pemetaan kode parameter)

| source | source_code | measure_code MEDSA | unit standar |
| --- | --- | --- | --- |
| CONTEC_HL7 | 8867-4 | HR | /min |
| CONTEC_HL7 | 59408-5 | SPO2 | % |
| CONTEC_HL7 | 8480-6 | NIBP_SYS | mmHg |
| CONTEC_HL7 | 8462-4 | NIBP_DIA | mmHg |
| CONTEC_HL7 | 9279-1 | RR | /min |
| CONTEC_HL7 | 8310-5 | TEMP | Cel |

Kode yang tidak ada di tabel ini tidak dibuang: pesan tetap disimpan dan kode itu ditandai untuk ditinjau.

### Konfigurasi gateway

| Kunci | Contoh nilai |
| --- | --- |
| listen_port | 2575 (atau port lain yang disepakati) |
| max_message_bytes | 65536 |
| ack_mode | ACK setelah pesan tersimpan di antrean |
| ingest_url | https://medsa-internal/v1/ingest/monitor |
| ingest_token | Token khusus gateway, disimpan di secret manager |
| stale_after_seconds | 300 (batas status "Data lama" di Assessment) |

## Alur langkah demi langkah

### A. Persiapan (sekali per kapal dan per monitor)

| Langkah | Pelaku | Yang dilakukan | Hasil |
| --- | --- | --- | --- |
| A1 | Tim jaringan dan penyedia satelit | Pastikan IP publik statis kapal; buka akses keluar dari monitor ke IP dan port gateway; blokir monitor ke tujuan lain | Kapal bisa menjangkau gateway |
| A2 | Tim server | Firewall server: port HL7 hanya menerima dari IP publik kapal | Port tertutup untuk internet umum |
| A3 | Admin Sistem | Isi gateway_vessels (IP kapal, zona waktu) | Kapal dikenal gateway |
| A4 | Admin Sistem | Daftarkan monitor di master perangkat, device_assignments, dan gateway_devices | Monitor dikenal gateway |
| A5 | Teknisi di kapal | Di menu jaringan monitor: isi IP server HL7 = IP publik gateway, port = listen_port; jangan isi identitas pasien di monitor | Monitor mulai mengirim |
| A6 | Site Medic dan Admin | Kirim data uji; Admin melihat kiriman diterima di layar Tinjauan data perangkat; tandai penempatan terverifikasi | Monitor siap dipakai |

### B. Pesan masuk di gateway (otomatis, setiap kiriman)

| Langkah | Pemeriksaan | Bila gagal |
| --- | --- | --- |
| B1 | Firewall: IP pengirim ada di daftar IP kapal | Koneksi ditolak di firewall, tidak sampai ke aplikasi |
| B2 | Gateway: IP pengirim terdaftar di gateway_vessels berstatus AKTIF | Koneksi ditutup, dicatat di log keamanan |
| B3 | Baca bingkai MLLP (0x0B … 0x1C 0x0D), ukuran ≤ max_message_bytes | Koneksi ditutup, dicatat |
| B4 | Parse HL7: struktur valid, jenis pesan ORU^R01, ada MSH-10 | ACK AE (error isi pesan) |
| B5 | MSH-4 terdaftar di gateway_devices berstatus AKTIF | ACK AR, pesan diarsipkan dengan status PERANGKAT_TIDAK_DIKENAL untuk ditinjau |
| B6 | Kapal milik MSH-4 sama dengan kapal milik IP pengirim | ACK AR, dicatat di log keamanan (kemungkinan IP dipalsukan atau alat salah konfigurasi) |
| B7 | Batas frekuensi per monitor belum terlampaui | ACK AR, dicatat |
| B8 | Simpan pesan mentah ke arsip dan antrean lokal gateway | Bila gagal simpan, jangan kirim ACK (monitor akan kirim ulang) |
| B9 | Kirim ACK AA ke monitor | — |
| B10 | Ubah ke JSON: petakan kode parameter, ubah waktu lokal ke UTC dengan zona waktu kapal | Kode tak dikenal ditandai, pesan tetap diteruskan |
| B11 | Kirim JSON ke POST /v1/ingest/monitor dengan token gateway | Tetap di antrean, kirim ulang dengan jeda bertahap |

### C. Ingest di MEDSA (otomatis)

| Langkah | Yang dilakukan |
| --- | --- |
| C1 | Verifikasi token gateway dan schema_version |
| C2 | Cek source_event_id di ingest_events. Bila sudah ada: balas duplicate: true, tidak menyimpan apa pun lagi |
| C3 | Simpan ingest_events (status DITERIMA) |
| C4 | Cari penempatan alat yang berlaku pada **waktu ukur**, bukan waktu diterima (device_assignments) |
| C5 | Simpan setiap parameter ke monitor_readings (staging) |
| C6 | Bila ada **sesi monitor aktif** untuk alat ini: tandai pembacaan sebagai milik encounter sesi itu (masih staging) dan kirim notifikasi ke layar Assessment dan Detail Kasus |
| C7 | Bila tidak ada sesi monitor: data tetap di staging, layar Assessment kapal itu menampilkan "Data monitor masuk, belum ditautkan ke pasien" |
| C8 | Balas gateway dengan jumlah parameter tersimpan |

### D. Menautkan monitor ke pasien (Site Medic, di Assessment)

| Langkah | Pelaku | Yang dilakukan | Data yang dibuat |
| --- | --- | --- | --- |
| D1 | Site Medic | Buka kasus, pilih pasien (encounter) di layar Assessment | — |
| D2 | Sistem | Tampilkan monitor yang mengirim data di kapal ini dalam 5 menit terakhir, beserta nilai terbaru dan umur datanya | — |
| D3 | Site Medic | Pilih monitor, centang "Monitor ini terpasang pada pasien ini", tekan **Konfirmasi monitor** | monitor_sessions (aktif), case_events MONITOR_SESSION_STARTED, audit |
| D4 | Sistem | Mulai saat itu, nilai monitor tampil di tabel vital Assessment dengan label sumber **Contec** dan waktu ukur | — (tampilan dari staging) |

### E. Menyimpan vital ke rekam medis (create di Assessment)

Ada tiga cara vital monitor masuk ke observations (rekam medis):

| Cara | Pelaku | Pemicu | Yang tersimpan |
| --- | --- | --- | --- |
| E1. Simpan ke assessment | Site Medic | Tombol **Simpan vital ke assessment** saat mengisi assessment | Nilai terbaru tiap parameter (satu titik), bertaut ke catatan assessment yang sedang ditulis |
| E2. Perekaman berdurasi | Dokter atau Alarm Center | Tombol **Mulai rekam** dengan durasi | Satu nilai per interval selama durasi (lihat dokumen Requirement Perekaman Vital) |
| E3. Vital manual | Site Medic | Isian manual | Nilai yang diketik, sumber MANUAL |

Setiap baris observations dari monitor menyimpan monitor_reading_id (asal data), source_type = DEVICE, waktu ukur, satuan, perangkat, dan pelaku yang menyimpan. Data sebelum konfirmasi sesi monitor **tidak** masuk rekam medis.

### F. Mengakhiri pemakaian monitor

| Langkah | Pelaku | Yang dilakukan |
| --- | --- | --- |
| F1 | Site Medic | Tekan **Akhiri sesi monitor** saat monitor dilepas atau dipindah ke pasien lain |
| F2 | Sistem | Tutup monitor_sessions; hentikan perekaman yang berjalan; data berikutnya dari monitor itu kembali ke status "belum ditautkan" |

## Contoh data lengkap

Skenario: monitor CMS-7Q2281 di kapal VSL-003 (IP publik 203.0.113.45, zona waktu WIB) mengirim vital pasien Agus Pratama pada 11 Desember 2026 pukul 13.14 WIB (06.14 UTC). Kasus MDS-2612-021, encounter ENC-0102.

### 1. Pesan HL7 dari monitor ke gateway

Satu baris = satu segmen, dipisah karakter CR (\r). <VT> = byte 0x0B, <FS> = 0x1C, <CR> = 0x0D.

```text
<VT>MSH|^~\&|CMS8000|CMS-7Q2281|MEDSA_GW|MEDSA|20261211131402||ORU^R01|MSG-7Q2281-000184|P|2.3.1
PID|||||^^||||||||||
PV1||I|BED1
OBR|1||||||20261211131400
OBX|1|NM|8867-4^Heart rate^LN||112|/min|||||F|||20261211131400
OBX|2|NM|59408-5^SpO2^LN||96|%|||||F|||20261211131400
OBX|3|NM|8480-6^NIBP systolic^LN||108|mmHg|||||F|||20261211131200
OBX|4|NM|8462-4^NIBP diastolic^LN||70|mmHg|||||F|||20261211131200
OBX|5|NM|9279-1^Resp rate^LN||22|/min|||||F|||20261211131400
OBX|6|NM|8310-5^Temperature^LN||36.8|Cel|||||F|||20261211131400
<FS><CR>
```

| Field | Isi | Dipakai untuk |
| --- | --- | --- |
| MSH-3 | CMS8000 | Model pengirim |
| MSH-4 | CMS-7Q2281 | **ID perangkat**, dicocokkan dengan IP kapal |
| MSH-7 | 20261211131402 | Waktu kirim (jam monitor, tanpa zona waktu) |
| MSH-9 | ORU^R01 | Jenis pesan hasil observasi |
| MSH-10 | MSG-7Q2281-000184 | **ID pesan**, kunci anti-duplikasi |
| PID | kosong | Identitas pasien sengaja tidak diisi di monitor |
| OBX-3 | 8867-4^Heart rate^LN | Kode parameter |
| OBX-5, OBX-6 | 112, /min | Nilai dan satuan |
| OBX-11 | F | Status hasil (final) |
| OBX-14 | 20261211131400 | **Waktu ukur** |

### 2. ACK dari gateway ke monitor

Diterima (AA):

```text
<VT>MSH|^~\&|MEDSA_GW|MEDSA|CMS8000|CMS-7Q2281|20261211131403||ACK^R01|ACK-20261211-000184|P|2.3.1
MSA|AA|MSG-7Q2281-000184
<FS><CR>
```

Error isi pesan (AE), misalnya MSH-10 kosong:

```text
<VT>MSH|^~\&|MEDSA_GW|MEDSA|CMS8000|CMS-7Q2281|20261211131503||ACK^R01|ACK-20261211-000185|P|2.3.1
MSA|AE||Pesan tidak memiliki MSH-10
ERR|^^^207&Application internal error&HL70357
<FS><CR>
```

Ditolak (AR), misalnya ID perangkat tidak cocok dengan IP kapal:

```text
<VT>MSH|^~\&|MEDSA_GW|MEDSA|CMS8000|CMS-7Q2290|20261211131603||ACK^R01|ACK-20261211-000186|P|2.3.1
MSA|AR|MSG-7Q2290-000051|Perangkat tidak terdaftar untuk IP pengirim
<FS><CR>
```

### 3. JSON dari gateway ke MEDSA

POST /v1/ingest/monitor, header Authorization: Bearer <token gateway>, Content-Type: application/json.

```json
{
  "schema_version": "1.0",
  "source": "CONTEC_HL7",
  "gateway_id": "GW-01",
  "received_at": "2026-12-11T06:14:03Z",
  "sender_ip": "203.0.113.45",
  "vessel_code": "VSL-003",
  "vessel_resolved_by": "PUBLIC_IP_AND_DEVICE_ID",
  "device_external_id": "CMS-7Q2281",
  "device_model": "CMS8000",
  "source_event_id": "MSG-7Q2281-000184",
  "message_type": "ORU^R01",
  "hl7_version": "2.3.1",
  "sent_at_device_local": "2026-12-11T13:14:02",
  "sent_at": "2026-12-11T06:14:02Z",
  "readings": [
    { "seq": 1, "measure_code": "HR",       "source_code": "8867-4",  "value": 112,  "unit": "/min", "result_status": "F", "measured_at": "2026-12-11T06:14:00Z" },
    { "seq": 2, "measure_code": "SPO2",     "source_code": "59408-5", "value": 96,   "unit": "%",    "result_status": "F", "measured_at": "2026-12-11T06:14:00Z" },
    { "seq": 3, "measure_code": "NIBP_SYS", "source_code": "8480-6",  "value": 108,  "unit": "mmHg", "result_status": "F", "measured_at": "2026-12-11T06:12:00Z" },
    { "seq": 4, "measure_code": "NIBP_DIA", "source_code": "8462-4",  "value": 70,   "unit": "mmHg", "result_status": "F", "measured_at": "2026-12-11T06:12:00Z" },
    { "seq": 5, "measure_code": "RR",       "source_code": "9279-1",  "value": 22,   "unit": "/min", "result_status": "F", "measured_at": "2026-12-11T06:14:00Z" },
    { "seq": 6, "measure_code": "TEMP",     "source_code": "8310-5",  "value": 36.8, "unit": "Cel",  "result_status": "F", "measured_at": "2026-12-11T06:14:00Z" }
  ],
  "unmapped_codes": [],
  "raw_ref": "gw-archive/2026/12/11/MSG-7Q2281-000184.hl7",
  "raw_sha256": "3f1c9a0e5b7d4c2e8a6f1b0d9c3e7a5f2b4d6e8c0a1f3b5d7e9c2a4f6b8d0e1c"
}
```

### 4. Respons MEDSA ke gateway

Pesan baru:

```json
{
  "status": "accepted",
  "ingest_event_id": "6b1f2a9c-3d4e-4f50-8a61-7b2c3d4e5f60",
  "duplicate": false,
  "readings_stored": 6,
  "device_assignment_id": "a2c4e6f8-1b3d-4f5a-9c7e-0d2f4a6c8e1b",
  "active_monitor_session_id": "c9e1a3b5-7d9f-4b2d-8f6a-1c3e5a7b9d0f"
}
```

Pesan yang sama dikirim ulang:

```json
{
  "status": "accepted",
  "ingest_event_id": "6b1f2a9c-3d4e-4f50-8a61-7b2c3d4e5f60",
  "duplicate": true,
  "readings_stored": 0
}
```

Token salah atau tidak ada: HTTP 401, gateway menahan pesan di antrean dan memberi peringatan ke Admin.

### 5. Baris di database setelah ingest

ingest_events:

| id | source | source_event_id | device_id | received_at | status |
| --- | --- | --- | --- | --- | --- |
| 6b1f2a9c-… | CONTEC_HL7 | MSG-7Q2281-000184 | (CMS-7Q2281) | 2026-12-11 06:14:03Z | DITERIMA |

monitor_readings (staging):

| id | ingest_id | device_assignment_id | measure_code | value | unit | measured_at |
| --- | --- | --- | --- | --- | --- | --- |
| r-001 | 6b1f2a9c-… | a2c4e6f8-… | HR | 112 | /min | 06:14:00Z |
| r-002 | 6b1f2a9c-… | a2c4e6f8-… | SPO2 | 96 | % | 06:14:00Z |
| r-003 | 6b1f2a9c-… | a2c4e6f8-… | NIBP_SYS | 108 | mmHg | 06:12:00Z |
| r-004 | 6b1f2a9c-… | a2c4e6f8-… | NIBP_DIA | 70 | mmHg | 06:12:00Z |
| r-005 | 6b1f2a9c-… | a2c4e6f8-… | RR | 22 | /min | 06:14:00Z |
| r-006 | 6b1f2a9c-… | a2c4e6f8-… | TEMP | 36.8 | Cel | 06:14:00Z |

### 6. Konfirmasi sesi monitor oleh Site Medic

POST /v1/encounters/ENC-0102/monitor-sessions:

```json
{
  "device_id": "d7e9f1a3-5b7d-4c9e-8f0a-2b4d6f8a0c1e",
  "started_at": "2026-12-11T06:13:30Z",
  "confirmation": "Monitor terpasang pada pasien ini"
}
```

Baris monitor_sessions:

| id | device | encounter | started_at | ended_at | confirmed_by |
| --- | --- | --- | --- | --- | --- |
| c9e1a3b5-… | CMS-7Q2281 | ENC-0102 | 06:13:30Z | (kosong) | Hendra (Site Medic) |

### 7. Simpan vital ke assessment (create)

Site Medic menekan **Simpan vital ke assessment**. Request POST /v1/encounters/ENC-0102/import-monitor:

```json
{
  "monitor_session_id": "c9e1a3b5-7d9f-4b2d-8f6a-1c3e5a7b9d0f",
  "mode": "LATEST_PER_MEASURE",
  "clinical_note_id": "n-ASM-0102-01",
  "note": "Vital saat assessment awal"
}
```

Respons:

```json
{
  "status": "created",
  "observations_created": 6,
  "skipped_already_saved": 0,
  "oldest_measured_at": "2026-12-11T06:12:00Z",
  "newest_measured_at": "2026-12-11T06:14:00Z"
}
```

Baris observations (rekam medis):

| encounter | measure_code | value | unit | observed_at | source_type | monitor_reading_id | recorded_by | entered_at |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ENC-0102 | HR | 112 | /min | 06:14:00Z | DEVICE | r-001 | Hendra | 06:15:10Z |
| ENC-0102 | SPO2 | 96 | % | 06:14:00Z | DEVICE | r-002 | Hendra | 06:15:10Z |
| ENC-0102 | NIBP_SYS | 108 | mmHg | 06:12:00Z | DEVICE | r-003 | Hendra | 06:15:10Z |
| ENC-0102 | NIBP_DIA | 70 | mmHg | 06:12:00Z | DEVICE | r-004 | Hendra | 06:15:10Z |
| ENC-0102 | RR | 22 | /min | 06:14:00Z | DEVICE | r-005 | Hendra | 06:15:10Z |
| ENC-0102 | TEMP | 36.8 | Cel | 06:14:00Z | DEVICE | r-006 | Hendra | 06:15:10Z |

Event yang tercatat di case_events: MONITOR_SESSION_STARTED (06:13:30Z, Hendra) dan VITALS_IMPORTED (06:15:10Z, Hendra, 6 parameter).

### 8. Log penolakan gateway

```json
{
  "ts": "2026-12-11T06:16:03Z",
  "level": "WARN",
  "event": "DEVICE_IP_MISMATCH",
  "sender_ip": "203.0.113.45",
  "ip_vessel": "VSL-003",
  "device_external_id": "CMS-7Q2290",
  "device_vessel": "VSL-001",
  "source_event_id": "MSG-7Q2290-000051",
  "ack": "AR",
  "correlation_id": "gw-01-20261211-061603-0042"
}
```

Log tidak memuat nilai vital atau identitas pasien.

## Tampilan dan proses di Assessment

Bagian Tanda vital di layar Assessment (ponsel Site Medic) melewati lima keadaan. Data monitor baru masuk rekam medis di keadaan 4.

| Keadaan | Kapan | Yang tampil | Tombol |
| --- | --- | --- | --- |
| 1. Tidak ada data monitor | Belum ada kiriman dari monitor kapal ini dalam batas stale_after_seconds | "Belum ada data monitor dari kapal ini" dan isian vital manual | Tambah vital manual |
| 2. Data masuk, belum ditautkan | Ada kiriman, tetapi belum ada sesi monitor untuk pasien ini | Kartu "Monitor CMS-7Q2281 mengirim data · terakhir 13.14 WIB". Nilai ditampilkan **abu-abu** sebagai pratinjau, dengan label "Belum masuk rekam medis" | Konfirmasi monitor |
| 3. Monitor dikonfirmasi | Site Medic sudah menekan Konfirmasi monitor | Tabel vital dengan nilai terbaru per parameter, label sumber **Contec**, waktu ukur, dan umur data (misalnya "1 menit lalu") | Simpan vital ke assessment · Akhiri sesi monitor |
| 4. Vital tersimpan | Site Medic menekan Simpan vital ke assessment | Baris vital bertanda **Tersimpan** dengan jam simpan dan nama penyimpan. Nilai yang tersimpan tidak berubah walaupun monitor terus mengirim | Simpan lagi (untuk titik waktu baru) |
| 5. Data lama atau monitor offline | Kiriman terakhir lebih lama dari stale_after_seconds | Peringatan oranye "Data monitor terakhir 12 menit lalu"; nilai terakhir tetap tampil dengan umurnya | Tambah vital manual |

**Aturan tampilan:**

- Waktu ditampilkan dalam zona waktu pengguna, dan waktu ukur selalu terlihat di setiap nilai.
- Nilai pratinjau (keadaan 2) tidak pernah tampil di Detail Kasus, riwayat, atau laporan.
- Tombol **Simpan vital ke assessment** menyimpan nilai **terbaru per parameter** saat tombol ditekan. Parameter yang sudah tersimpan dengan waktu ukur yang sama tidak disimpan dua kali.
- Setelah disimpan, vital muncul di Detail Kasus (dilihat dokter dan Alarm Center), di grafik vital, dan di tab Riwayat dengan label "Contec · disimpan Hendra 13.15".
- Dokter dan Alarm Center melihat nilai terbaru dari sesi monitor yang sudah dikonfirmasi secara langsung (tanpa menunggu Simpan), dengan label "Langsung dari monitor, belum tersimpan". Untuk merekam berkala mereka memakai **Mulai rekam**.

**Pembaruan layar:** polling 5–10 detik untuk demo, lalu SSE. Saat sinyal kapal putus, ponsel menampilkan nilai terakhir yang diterima beserta umurnya, dan tombol Simpan menunggu koneksi pulih.

## Diagram urutan end-to-end

Urutan lengkap dari pemasangan monitor sampai vital tersimpan di assessment dan terlihat dokter. Diagram ditampilkan di bawah.

![Diagram urutan end-to-end](img/gateway-contec-2.png)

## Penanganan error, offline, dan keamanan

### Error dan kondisi khusus

| Kondisi | Perilaku gateway | Perilaku MEDSA dan tampilan |
| --- | --- | --- |
| IP tidak terdaftar | Ditolak di firewall atau koneksi ditutup; log keamanan | — |
| Monitor tidak terdaftar | ACK AR; pesan diarsipkan sebagai PERANGKAT_TIDAK_DIKENAL | Muncul di layar Tinjauan data perangkat; bisa diproses ulang setelah didaftarkan |
| ID monitor tidak cocok dengan IP kapal | ACK AR; log keamanan | Peringatan ke Admin |
| Format HL7 rusak | ACK AE | — |
| Kode parameter tidak dikenal | ACK AA; kode dicatat di unmapped_codes | Parameter itu tidak tampil sampai pemetaan ditambahkan |
| Pesan dikirim ulang | ACK AA lagi | duplicate: true, tidak ada data ganda |
| MEDSA tidak bisa dihubungi | Pesan tetap di antrean gateway, kirim ulang dengan jeda bertahap | Data muncul setelah pulih, dengan waktu ukur asli |
| Internet kapal putus | Monitor tidak bisa mengirim; data periode itu hilang kecuali monitor menyimpan dan mengirim ulang (tergantung model) | Assessment menampilkan Data lama; Site Medic memakai vital manual |
| Jam monitor tidak tepat | Gateway membandingkan MSH-7 dengan waktu terima; selisih lebih dari 5 menit ditandai | Peringatan "Jam monitor tidak sinkron" ke Admin; nilai tetap ditampilkan dengan tanda |
| Monitor dipindah ke kapal lain | Ditolak sampai gateway_devices dan device_assignments diperbarui | Admin memperbarui penempatan |

### Keamanan tanpa VPN

| Lapisan | Pengaman |
| --- | --- |
| Jaringan server | Firewall hanya menerima port HL7 dari IP publik statis kapal; port lain tertutup |
| Jaringan kapal | Monitor hanya boleh keluar ke IP gateway; IP bawaan Contec diblokir |
| Gateway | Kecocokan IP kapal dengan ID perangkat, batas ukuran dan frekuensi pesan, log penolakan tanpa data klinis |
| Gateway ke MEDSA | HTTPS di jaringan internal, token khusus gateway (lebih baik mTLS), token disimpan di secret manager |
| Data | Identitas pasien tidak diketik di monitor; penautan pasien hanya di aplikasi |
| Pemantauan | Peringatan untuk lonjakan penolakan, monitor diam lebih dari ambang, antrean gateway menumpuk |
| Tata kelola | Persetujuan tertulis tim keamanan Pertamina atas risiko HL7 tanpa enkripsi |

**Alternatif bila nanti dibutuhkan enkripsi tanpa VPN:** pasang gateway kecil di LAN kapal yang menerima MLLP dari monitor lalu meneruskan ke server lewat HTTPS. Desain gateway server tetap dipakai; jalur masuknya berganti dari MLLP ke HTTPS.

## Skenario uji

| No | Skenario | Hasil yang diharapkan |
| --- | --- | --- |
| GW-01 | Monitor terdaftar mengirim pesan valid dari IP kapal yang benar | ACK AA; 6 baris monitor_readings; Assessment menampilkan keadaan 2 |
| GW-02 | Koneksi dari IP yang tidak terdaftar | Ditolak sebelum aplikasi; tercatat di log firewall |
| GW-03 | Monitor tidak terdaftar mengirim dari IP kapal yang benar | ACK AR; muncul di Tinjauan data perangkat |
| GW-04 | Monitor VSL-001 mengirim dari IP VSL-003 | ACK AR; log DEVICE_IP_MISMATCH |
| GW-05 | Pesan yang sama dikirim tiga kali | Satu set data; respons duplicate: true untuk kiriman kedua dan ketiga |
| GW-06 | Pesan rusak atau tanpa MSH-10 | ACK AE; tidak ada data tersimpan |
| GW-07 | Pesan lebih besar dari batas | Koneksi ditutup; tercatat |
| GW-08 | MEDSA mati 10 menit lalu hidup lagi | Semua pesan selama 10 menit masuk setelah pulih, tanpa duplikat, dengan waktu ukur asli |
| GW-09 | Kode parameter baru yang belum dipetakan | Pesan diterima; kode tercatat di unmapped_codes |
| GW-10 | Jam monitor berbeda 20 menit dari jam server | Data diterima dan ditandai; Admin mendapat peringatan |
| AS-01 | Site Medic mengonfirmasi monitor untuk pasien | monitor_sessions aktif; Assessment pindah ke keadaan 3 |
| AS-02 | Site Medic menekan Simpan vital ke assessment | 6 baris observations dengan monitor_reading_id; event VITALS_IMPORTED |
| AS-03 | Simpan ditekan dua kali tanpa data baru | Tidak ada baris ganda; respons skipped_already_saved |
| AS-04 | Data monitor sebelum konfirmasi | Tidak masuk rekam medis; tidak tampil di Detail Kasus |
| AS-05 | Monitor diam lebih dari 5 menit | Assessment menampilkan Data lama |
| AS-06 | Site Medic mengakhiri sesi monitor | Sesi tertutup; perekaman berjalan ikut berhenti; data berikutnya kembali ke keadaan 2 |
| AS-07 | Dokter membuka Detail Kasus setelah AS-02 | Vital tampil dengan label Contec, waktu ukur, dan penyimpan |

Semua skenario gateway bisa diuji dengan **simulator** (script yang mengirim HL7 lewat MLLP) sebelum monitor fisik tersedia.

## Pertanyaan terbuka

| No | Pertanyaan | Pihak |
| --- | --- | --- |
| 1 | Apakah kelima kapal punya IP publik statis, dan berapa IP per kapal | Tim jaringan dan penyedia satelit |
| 2 | Model dan firmware monitor di tiap kapal; apakah sudah dipasang patch yang mematikan jaringan | Tim kapal dan vendor |
| 3 | Dokumen HL7 resmi Contec: versi, isi MSH-4, kode parameter, format waktu, apakah menunggu ACK, apakah mengirim ulang saat koneksi pulih | Vendor Contec |
| 4 | Seberapa sering monitor mengirim data (per detik, per menit, saat ada perubahan) | Vendor Contec |
| 5 | Port gateway yang disepakati | Tim jaringan |
| 6 | Persetujuan risiko HL7 tanpa enkripsi lewat internet | Tim keamanan Pertamina |
| 7 | Ambang Data lama (usulan 5 menit) | PJ Klinik dan tim operasi |
| 8 | Berapa lama pesan mentah diarsipkan | PJ Klinik dan Pertamina |
