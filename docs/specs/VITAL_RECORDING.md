# Requirement: Perekaman Vital dan Riwayat Assessment

Sumber: `docs/specs/VITAL_RECORDING.pdf` (9 Des 2026, bagus). Konversi markdown; isi sama dengan PDF kecuali bagian Keputusan dan Perbandingan.

Fitur ini menambahkan dua hal ke MEDSA Kapal Pertamina: perekaman vital dari monitor Contec dengan durasi yang diinput user, dan riwayat assessment per kasus. Melengkapi Rancangan Teknis MEDSA dan Handoff Programmer (backlog P0.03, P0.04, P0.05).

> Kode status/enum di dokumen ini sudah diselaraskan ke CLAUDE.md aturan 14 (bahasa Inggris). Label UI tetap bahasa Indonesia, lihat §Keputusan.

## Keputusan (9 Des 2026)

| No | Keputusan |
| --- | --- |
| K-1 | Kode DB/API bahasa Inggris (aturan 14). `vital_recordings.status`: `RUNNING` (Berjalan), `COMPLETED` (Selesai), `STOPPED` (Dihentikan). `started_role` memakai `role_code` yang ada: `DOCTOR`, `ALARM_CENTER`. Aksi: `START`, `COMPLETE`, `STOP`, `AUTO_STOP`. |
| K-2 | `POST /v1/encounters/{id}/import-monitor`, ingest Contec, dan `monitor_readings` **belum ada**. Fitur ini ikut membangunnya (lihat Gap G-1). |
| K-3 | Pertanyaan terbuka #4 diputuskan: **Alarm Center boleh melihat riwayat assessment lengkap** (cakupan kapalnya). Matriks hak akses di bawah sudah diperbarui. |
| K-4 | Kolom waktu ukur di `observations` bernama `measured_at` (skema `001_core`), bukan `observed_at` seperti di ERD PDF. |
| K-5 | G-2: tab Riwayat fase 1 membaca sumber yang sudah ada (`case_events`, `case_work_logs`, JSONB kasus, `vital_recordings`, `observations`, `monitor_sessions`). RME terstruktur menyusul. |
| K-6 | G-3: `encounters` (+ `patients` sementara) dibuat otomatis saat sesi monitor pertama; path API berbasis kasus (`/cases/{id}/vital-panel`, `/cases/{id}/monitor-sessions`, `/cases/{id}/vital-recordings`). |
| K-7 | C-5 (keputusan 9 Des): **Alarm Center boleh mulai rekam kapan saja** dalam cakupan kapalnya, juga sebelum ada dokter, supaya riwayat vital sudah ada saat dokter menerima. **Dokter baru boleh mulai/hentikan rekam setelah menerima** (`ACCEPTED`/`IN_CONSULTATION`); dokter `ASSIGNED` sudah bisa melihat perekaman yang dimulai Alarm Center. |

## Perbandingan dengan requirement sebelumnya

Acuan: `docs/REQUIREMENTS.md`, `docs/TECHNICAL.md`, kode di branch `feat/modal-dialog` (migrasi terakhir `012`).

### Selaras (memperluas yang sudah ada)

| Requirement lama | Hubungan |
| --- | --- |
| SM-28 (S2+) monitor Contec, Site Medic wajib centang "monitor terpasang pada pasien" sebelum data masuk RME | Menjadi `monitor_sessions` + `POST /encounters/{id}/monitor-sessions` (VR-01, VR-04, VR-13). |
| MON-02, MON-04 (S2+) ingest → `monitor_readings` (staging) → RME hanya setelah konfirmasi | Sama; perekaman menambah penyalinan berulang per interval. |
| MON-05 simulator HL7 | = VR-14. |
| DR-07, aturan 10: SIGNED tidak bisa diubah, koreksi lewat addendum | = VR-13, RA-04. |
| PJ-04 (S2+) riwayat catatan per kasus (keputusan, addendum, versi instruksi, ack) | Diperluas menjadi tab Riwayat (RA-01..06) dan dibuka untuk role klinis + Alarm Center. |
| SM-41 instruksi: ack diterima/dilaksanakan terpisah, versi lama tetap | Sumber item Instruksi/Konfirmasi di Riwayat. |
| Aturan 7–9, 11: satu transaksi, event append-only, `event_at` ≠ `entered_at`, constraint di DB | Diikuti: partial unique index, CHECK, `case_events` + audit + outbox per aksi. |
| AC-06 polling 7 detik, SSE dari outbox nanti | PDF: polling 5–10 detik. Pakai 7 detik yang sudah ada. |

### Bertentangan atau perlu diputuskan

| ID | Konflik | Usulan |
| --- | --- | --- |
| C-1 | §0.1 REQUIREMENTS: "**Grafik device = TODO**"; MON-*, SM-28 bertanda S2+. Fitur ini menarik Contec ke depan. | Fitur ini menggantikan TODO tersebut; tandai di §0.1 setelah disetujui. |
| C-2 | §2.1 matriks role: Alarm Center "info klinis seperlunya". K-3 memberi Alarm Center riwayat lengkap. | Perbarui §2.1 REQUIREMENTS (dilakukan di branch ini). |
| C-3 | TECHNICAL §7: `POST /encounters/{id}/observations` hanya Site Medic tulis, **Dokter** baca. PDF memberi Alarm Center akses baca grafik vital. | Tambah Alarm Center (cakupan kapal) dan PJ Klinik ke pembaca. |
| C-4 | TECHNICAL §6: Viewer membaca kasus "tanpa riwayat"; Admin ditolak. PDF RA-UAT-04 sama (403). | Selaras; dicatat agar endpoint `history` memakai daftar pembaca baru, bukan `CASE_READERS` (yang memuat Viewer). |
| C-5 | Dokter di TECHNICAL §6 membaca kasus yang **pernah** ditugaskan; PDF: mulai rekam hanya penugasan **aktif** (`ASSIGNED`/`ACCEPTED`/`IN_CONSULTATION`, VR-UAT-04). | Tidak konflik: baca = pernah ditugaskan, tulis = aktif. Pakai `ACTIVE_ASSIGNMENT` di `state_machines.py`. PDF menyebut "Diterima atau Konsultasi" saja; perlu konfirmasi apakah `ASSIGNED` (belum diterima) boleh mulai rekam. Default: tidak. |
| C-6 | ERD PDF: `monitor_readings.device_assignment_id` (alat ↔ kapal), `monitor_sessions.device_id` (alat ↔ pasien). | Job: `monitor_sessions.device_id` → `device_assignments.device_id` aktif pada `measured_at` → `monitor_readings`. Tidak perlu kolom tambahan. |
| C-7 | Konfigurasi "diatur PJ Klinik" (min/maks durasi, interval, aturan nilai). Belum ada tabel konfigurasi runtime; aturan 6 = semua config dari `.env` tanpa default. | Fase 1: env (`VITAL_RECORDING_MIN_MINUTES`, `_MAX_MINUTES`, `_INTERVAL_SECONDS`, `_VALUE_RULE`); UI PJ Klinik menyusul bersama ADM-11. `interval_seconds` tetap disalin per perekaman. |
| C-8 | "Job perekaman (worker yang sama dengan outbox)": worker outbox **belum ada**; `outbox_events` hanya ditulis. | Perlu proses worker baru (container terpisah di compose). Masuk VR-06. |

### Gap: prasyarat yang belum dibangun

| ID | Gap | Dampak |
| --- | --- | --- |
| G-1 | Tabel `monitor_readings`, `ingest_events` belum ada (hanya disebut `shortcut:` di `001_core`); tidak ada endpoint ingest HL7 maupun `import-monitor`. | Tanpa ini perekaman tidak punya data. Tambah tiket **VR-00**: migrasi `ingest_events` + `monitor_readings` + `observations.monitor_reading_id`, endpoint ingest gateway (API key, dedup `source_event_id`), sebelum VR-06. Format HL7 Contec masih keputusan terbuka vendor (§14). |
| G-2 | **RME terstruktur belum dipakai.** `encounters`, `observations`, `clinical_notes`, `clinical_instructions`, `instruction_acks` ada di skema tapi tidak ada model/endpoint; data klinis saat ini disimpan JSONB di `cases` (`vital`, `clinical`, `review`) + `case_work_logs`. | Tab Riwayat sesuai PDF (sumber `clinical_notes` dll.) akan **kosong**. Pilihan: (a) Riwayat fase 1 membaca sumber yang ada: `case_events`, `case_work_logs`, `cases.vital`/`clinical` (snapshot), `vital_recordings`, `observations`, `monitor_sessions`; (b) bangun dulu P0.03 RME (notes, sign, addendum, instruksi, ack). Usulan: (a), dengan tipe item yang bisa ditambah saat RME terstruktur ada. Perlu keputusan. |
| G-3 | Tidak ada `encounters` yang dibuat saat kasus dibuka (satu kasus = satu encounter, `encounters.patient_id` NOT NULL tapi `patients` juga belum diisi kode). | Endpoint PDF memakai `/encounters/{id}`. Pilihan: buat encounter + patient saat kasus dikirim, atau pakai path `/cases/{id}/…`. Usulan: path `/cases/{id}/monitor-sessions`, `/cases/{id}/vital-recordings`, `/cases/{id}/observations`, `/cases/{id}/history` dan tabel tetap FK ke `encounters` yang dibuat otomatis saat SUBMIT_ASSESSMENT. Perlu keputusan. |
| G-4 | Vital manual saat ini teks bebas di `cases.vital` (`hr`, `bp`, …), bukan baris `observations` (SM-27 belum dibangun). | Grafik hanya menampilkan data Contec + manual baru; vital lama di JSONB tampil sebagai satu titik snapshot. |
| G-5 | Library grafik belum ada di frontend. | VR-11 butuh satu dependency grafik (usulan: `uplot`, kecil) atau SVG manual. |
| G-6 | Kode error baru belum ada di katalog TECHNICAL §2. | Tambah: `MONITOR_SESSION_REQUIRED` (422), `RECORDING_ACTIVE` (409), `MONITOR_SESSION_ACTIVE` (409), `DURATION_OUT_OF_RANGE` (422); pakai `REASON_REQUIRED`, `INVALID_TRANSITION`, `NOT_ASSIGNED` yang ada. |

Estimasi PDF (22 hari) tidak memasukkan G-1, G-2(b), G-3, dan worker (C-8).

## Ringkasan dan ruang lingkup

| Fitur | Ringkasan |
| --- | --- |
| Perekaman vital | Dokter atau Alarm Center menekan **Mulai rekam** dan mengisi durasi (misalnya 60 menit). Selama durasi itu, hasil ukur monitor Contec untuk pasien direkam ke RME pada interval tetap. Berhenti otomatis saat durasi habis, atau dihentikan lebih awal dengan alasan. |
| Riwayat assessment | Tab **Riwayat** di Detail Kasus menampilkan semua catatan klinis, vital, perekaman, instruksi, dan konfirmasinya dalam satu garis waktu, dengan filter rentang waktu dan jenis. |

**Termasuk:** tombol mulai dan hentikan perekaman, input durasi, status perekaman berjalan, grafik dan tabel vital per rentang waktu, garis waktu riwayat assessment, pencatatan audit.

**Tidak termasuk:** alarm klinis otomatis (misalnya peringatan SpO₂ rendah), analisis atau rekomendasi medis, perubahan alur penugasan dokter dan medevac.

**Dasar:** endpoint `POST /v1/encounters/{id}/import-monitor` (impor data monitor setelah pasien dan perangkat diverifikasi), aturan vital wajib mencatat waktu ukur, satuan, sumber, dan waktu input, serta larangan vital ganda saat pesan diterima ulang. Perekaman berdurasi dan tab riwayat adalah tambahan di atasnya.

## Aturan bisnis

### Perekaman vital

| Kode | Aturan |
| --- | --- |
| VR-01 | Perekaman hanya bisa dimulai bila ada sesi monitor aktif yang sudah dikonfirmasi Site Medic atau Alarm Center untuk pasien kasus ini (monitor dan pasien terverifikasi). |
| VR-02 | User wajib mengisi durasi dalam menit sebelum Mulai rekam. Pilihan cepat 15, 30, 60, 120 menit, atau isian bebas. Batas min/maks di konfigurasi (usulan 5–240 menit). |
| VR-03 | Waktu mulai = waktu server saat permintaan diterima; waktu selesai rencana = mulai + durasi. |
| VR-04 | Selama perekaman, sistem menyalin hasil ukur monitor ke `observations` pada interval tetap (usulan 1 menit, diatur PJ Klinik). Setiap salinan mencatat sumber `DEVICE`, waktu ukur, satuan, ID perekaman, dan perangkat. |
| VR-05 | Hanya satu perekaman aktif per pasien (encounter) dan per monitor. Permintaan kedua ditolak 409. |
| VR-06 | Berhenti otomatis saat durasi habis (status COMPLETED). |
| VR-07 | Bisa dihentikan lebih awal oleh role berwenang, wajib alasan (status STOPPED). |
| VR-08 | Bila sesi monitor diakhiri Site Medic (monitor dilepas/dipindah), perekaman berjalan ikut berhenti: STOPPED, alasan "sesi monitor diakhiri". |
| VR-09 | Bila monitor offline di tengah perekaman, perekaman tetap berjalan sampai durasi habis. Rentang tanpa data dicatat sebagai celah, tidak diisi dan tidak disambung. |
| VR-10 | Kiriman terlambat yang waktu ukurnya masih dalam rentang perekaman tetap direkam. Penentuan memakai waktu ukur, bukan waktu diterima. |
| VR-11 | Pesan kiriman ulang tidak menghasilkan rekaman ganda (kunci unik per perekaman, parameter, interval). |
| VR-12 | Mulai, selesai, dan penghentian tercatat di `case_events` dan audit, lengkap pelaku dan waktu. |
| VR-13 | Hasil perekaman tidak bisa diedit/dihapus. Koreksi lewat prosedur addendum klinik. |

### Riwayat assessment

| Kode | Aturan |
| --- | --- |
| RA-01 | Per kasus, satu garis waktu: assessment Site Medic, catatan perkembangan, keputusan dokter, addendum, vital (Contec dan manual), perekaman vital, instruksi beserta versinya, konfirmasi diterima dan dilaksanakan. |
| RA-02 | Tiap item: waktu kejadian dan waktu input (bila beda), pelaku, sumber, status (Draft/Disahkan). |
| RA-03 | Filter: rentang waktu (15 menit, 1 jam, 6 jam, sejak kasus dibuka, rentang khusus) dan jenis item. |
| RA-04 | Catatan yang dikoreksi tetap tampil, bertaut ke addendum penggantinya. Versi instruksi lama tampil bertanda "digantikan". |
| RA-05 | Catatan Draft hanya tampil untuk penulisnya dan PJ Klinik. Role lain hanya melihat yang sudah disahkan. |
| RA-06 | Riwayat hanya baca, tanpa aksi ubah. Setiap pembukaan riwayat klinis tercatat di audit. |

## Hak akses

Tombol perekaman hanya untuk Dokter dan Alarm Center. Semua pengecekan di backend; UI hanya menyembunyikan tombol.

| Aksi | Site Medic | Alarm Center | Dokter MEDSA | PJ Klinik | Admin Sistem | Viewer Pertamina |
| --- | --- | --- | --- | --- | --- | --- |
| Mulai rekam (input durasi) | Tidak | Ya, kapal dalam cakupannya, kapan saja (juga sebelum ada dokter, K-7) | Ya, setelah menerima penugasan (Diterima atau Konsultasi) | Tidak | Tidak | Tidak |
| Hentikan rekam (wajib alasan) | Tidak | Ya | Ya, setelah menerima penugasan | Tidak | Tidak | Tidak |
| Melihat status perekaman berjalan | Ya (banner ponsel, supaya monitor tetap terpasang) | Ya | Ya | Ya | Tidak | Tidak |
| Melihat grafik dan tabel vital | Ya, kapal sendiri | Ya, ringkasan seperlunya | Ya | Ya | Tidak | Tidak |
| Melihat riwayat assessment lengkap | Ya, kapal sendiri | Ya, kapal dalam cakupannya (K-3) | Ya | Ya | Tidak | Tidak |
| Konfirmasi atau akhiri sesi monitor | Ya | Tidak | Tidak | Tidak | Tidak | Tidak |

Catatan: Admin tetap ditolak dari isi RME. Pembatasan Alarm Center "info klinis seperlunya" tidak berlaku untuk riwayat assessment (K-3).

## Alur perekaman

Perekaman selalu didahului konfirmasi sesi monitor oleh Site Medic; tombol baru aktif setelah itu.

1. Site Medic mengonfirmasi sesi monitor di layar Assessment: monitor X terpasang pada pasien A. Sistem membuat `monitor_sessions` aktif.
2. Dokter atau Alarm Center membuka Detail Kasus; panel Perekaman vital menampilkan monitor terpasang dan status data terakhir.
3. User mengisi durasi (pilihan cepat/isian bebas) dan catatan opsional, lalu Mulai rekam.
4. Backend memvalidasi: role dan penugasan (403), sesi monitor aktif (422), tidak ada perekaman aktif lain (409), durasi dalam batas (422). Bila lolos: `vital_recordings` RUNNING, `case_events` `VITAL_RECORDING_STARTED`, dan audit.
5. Job berjalan tiap interval: ambil `monitor_readings` dengan waktu ukur di rentang perekaman, salin ke `observations` dengan `recording_id`. Interval tanpa data = celah.
6. Semua layar melihat status: sisa waktu, jumlah titik terekam, data terakhir. Site Medic melihat banner "Perekaman berjalan, jangan lepas monitor".
7. Perekaman berakhir dengan salah satu cara:
   a. durasi habis: job menutup sebagai COMPLETED;
   b. dihentikan user berwenang dengan alasan: STOPPED;
   c. sesi monitor diakhiri Site Medic: STOPPED otomatis.
8. Setelah berakhir, job tetap menerima kiriman terlambat dengan waktu ukur di dalam rentang (VR-10); hasil akhir tampil di tab Riwayat dan grafik vital.

```mermaid
sequenceDiagram
    autonumber
    participant SM as Site Medic
    participant DA as Dokter / Alarm Center
    participant BE as Backend MEDSA
    participant JOB as Job perekaman
    participant MON as Monitor Contec (via gateway)
    SM->>BE: Konfirmasi monitor X terpasang pada pasien A
    BE-->>SM: Sesi monitor aktif
    MON->>BE: Kirim hasil ukur (HL7), disimpan di monitor_readings
    DA->>BE: Mulai rekam (durasi 60 menit)
    BE->>BE: Cek role, penugasan, sesi monitor, perekaman aktif
    BE-->>DA: 201 RUNNING, selesai pukul 23.14
    loop Tiap interval (1 menit) sampai durasi habis
        JOB->>BE: Salin hasil ukur interval ke observations
        JOB->>BE: Catat celah bila interval tanpa data
    end
    alt Durasi habis
        JOB->>BE: Status COMPLETED
    else Dihentikan user (wajib alasan)
        DA->>BE: Hentikan rekam
        BE-->>DA: Status STOPPED
    else Sesi monitor diakhiri
        SM->>BE: Akhiri sesi monitor
        BE->>BE: Perekaman STOPPED otomatis
    end
    DA->>BE: Buka grafik vital dan tab Riwayat
```

## Status perekaman

RUNNING satu-satunya status aktif; COMPLETED dan STOPPED final.

| Aksi | Dari → Ke | Siapa | Wajib |
| --- | --- | --- | --- |
| START | (baru) → RUNNING | Dokter dengan penugasan aktif, atau Alarm Center | `duration_minutes`; sesi monitor aktif; tidak ada perekaman aktif lain |
| COMPLETE | RUNNING → COMPLETED | Sistem (job), saat waktu selesai rencana tercapai | — |
| STOP | RUNNING → STOPPED | Dokter atau Alarm Center | `reason` |
| AUTO_STOP | RUNNING → STOPPED | Sistem, saat sesi monitor diakhiri | Alasan otomatis |

Ditambahkan ke `state_machines.py` yang sudah ada, dengan pola dan pemetaan error yang sama (403, 409, 422).

```mermaid
stateDiagram-v2
    [*] --> RUNNING: START (Dokter aktif / Alarm Center, isi durasi)
    RUNNING --> COMPLETED: COMPLETE (sistem, durasi habis)
    RUNNING --> STOPPED: STOP (Dokter / Alarm Center, wajib alasan)
    RUNNING --> STOPPED: AUTO_STOP (sesi monitor diakhiri)
    COMPLETED --> [*]
    STOPPED --> [*]
```

## Model data

Dua tabel baru, kolom baru di `observations`, dan konfigurasi. Riwayat assessment tidak butuh tabel baru.

### Tabel baru: `monitor_sessions`

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| `id` | uuid PK | |
| `device_id` | uuid FK → devices | Monitor yang dipakai |
| `encounter_id` | uuid FK → encounters | Episode pasien (sekaligus kasus dan pasien) |
| `started_at` | timestamptz | Waktu monitor dikonfirmasi terpasang |
| `ended_at` | timestamptz, null | Waktu sesi diakhiri |
| `confirmed_by`, `ended_by` | uuid FK → users | Site Medic yang mengonfirmasi dan mengakhiri |

Constraint: satu sesi aktif per monitor dan satu per encounter (indeks unik parsial `WHERE ended_at IS NULL`).

### Tabel baru: `vital_recordings`

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| `id` | uuid PK | |
| `encounter_id` | uuid FK → encounters | Pasien yang direkam |
| `monitor_session_id` | uuid FK → monitor_sessions | Sesi monitor yang dipakai |
| `status` | text | RUNNING, COMPLETED, STOPPED |
| `duration_minutes` | int | Durasi input user; CHECK dalam batas konfigurasi |
| `interval_seconds` | int | Disalin dari konfigurasi saat mulai, supaya perubahan konfigurasi tidak mengubah perekaman lama |
| `started_at` | timestamptz | Waktu tombol ditekan (waktu server) |
| `planned_end_at` | timestamptz | `started_at` + durasi |
| `ended_at` | timestamptz, null | Waktu berakhir sebenarnya |
| `started_by`, `started_role` | uuid FK, text | Pelaku dan role saat mulai (`DOCTOR` atau `ALARM_CENTER`) |
| `stopped_by`, `stop_reason` | uuid FK null, text null | Wajib bila STOPPED |
| `note` | text, null | Catatan opsional saat mulai |
| `points_recorded`, `gap_intervals` | int | Ringkasan tampilan, diperbarui job |

Constraint: satu RUNNING per encounter (indeks unik parsial); `stop_reason` wajib bila STOPPED; `ended_at` wajib bila status bukan RUNNING.

### Kolom baru di `observations`

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| `recording_id` | uuid FK → vital_recordings, null | Terisi untuk vital dari perekaman |
| `bucket_start` | timestamptz, null | Awal interval perekaman |

Indeks unik `(recording_id, measure_code, bucket_start)` mencegah rekaman ganda saat kiriman ulang (VR-11). Indeks `(encounter_id, measured_at)` untuk query rentang waktu grafik dan riwayat.

```mermaid
erDiagram
    encounters ||--o{ monitor_sessions : dipantau
    devices ||--o{ monitor_sessions : dipakai
    encounters ||--o{ vital_recordings : direkam
    monitor_sessions ||--o{ vital_recordings : sumber
    encounters ||--o{ observations : vital
    devices ||--o{ monitor_readings : mengirim
    vital_recordings |o--o{ observations : menghasilkan
    monitor_readings |o--o{ observations : disalin
    monitor_readings {
        uuid id PK
        uuid device_assignment_id FK
        text measure_code
        numeric value
        timestamptz measured_at
    }
    observations {
        uuid id PK
        uuid encounter_id FK
        text measure_code
        numeric value
        timestamptz measured_at
        text source_type
        uuid monitor_reading_id FK
        uuid recording_id FK "baru"
        timestamptz bucket_start "baru"
    }
```

### Konfigurasi (diatur PJ Klinik)

| Kunci | Usulan nilai |
| --- | --- |
| `vital_recording.min_minutes` | 5 |
| `vital_recording.max_minutes` | 240 |
| `vital_recording.quick_options` | 15, 30, 60, 120 |
| `vital_recording.interval_seconds` | 60 |
| `vital_recording.value_rule` | Nilai terakhir dalam interval (alternatif: rata-rata) |

### Event dan audit baru

`case_events.event_type`: `VITAL_RECORDING_STARTED`, `VITAL_RECORDING_COMPLETED`, `VITAL_RECORDING_STOPPED`, `MONITOR_SESSION_STARTED`, `MONITOR_SESSION_ENDED`. Audit mencatat setiap pembukaan riwayat dan grafik vital.

### Sumber data tab Riwayat

| Jenis item | Tabel sumber |
| --- | --- |
| Assessment, perkembangan, keputusan dokter, ringkasan rujukan, addendum | `clinical_notes` |
| Vital Contec dan manual | `observations` |
| Perekaman vital | `vital_recordings` |
| Instruksi dan versinya | `clinical_instructions` |
| Konfirmasi diterima dan dilaksanakan | `instruction_acks` |
| Sesi monitor | `monitor_sessions` |

## API dan job latar

| Method dan path | Siapa | Request | Respons dan error |
| --- | --- | --- | --- |
| `POST /v1/cases/{id}/monitor-sessions` | Site Medic, Alarm Center | `device_id`, `started_at` | 201, tanpa blocker: sistem mencari kasus tempat monitor masih aktif dan mengakhiri sesinya (alasan "Monitor dipindah ke kasus …"); sesi pasien ini di monitor lain juga diakhiri ("Diganti monitor lain"); perekaman yang berjalan di sana berhenti (VR-08). Monitor yang sama dikonfirmasi ulang = sesi yang sama. Lock: baris device, lalu kasus urut id (tidak deadlock). UI: satu panel Perekaman vital; tiap monitor satu baris dengan statusnya ("Tersedia" / "Dipakai MED-…"), tombol "Pindahkan ke pasien ini"; tanpa banner; dialog hanya bila perekaman berjalan di kasus lama |
| `POST /v1/monitor-sessions/{id}/end` | Site Medic, Alarm Center | `ended_at`, `reason` | 200; ikut menghentikan perekaman berjalan (VR-08) |
| `POST /v1/encounters/{id}/vital-recordings` | Dokter (penugasan aktif), Alarm Center | `duration_minutes`, `note` | 201 dengan `id`, `planned_end_at`, `interval_seconds`; 403 role; 409 ada perekaman aktif; 422 tanpa sesi monitor atau durasi di luar batas |
| `POST /v1/vital-recordings/{id}/stop` | Dokter, Alarm Center | `reason` | 200; 422 tanpa alasan atau status bukan RUNNING |
| `GET /v1/encounters/{id}/vital-recordings` | Role klinis dan Alarm Center | — | Daftar perekaman dengan status dan ringkasan |
| `GET /v1/encounters/{id}/observations` | Sesuai hak akses | `from`, `to`, `measure`, `source`, `recording_id`, `granularity` | Deret waktu vital; `granularity=1m` meringkas per menit (min, rata-rata, maks) |
| `GET /v1/encounters/{id}/history` | Sesuai hak akses | `from`, `to`, `types[]`, `cursor` | Garis waktu gabungan, urut waktu kejadian, dengan paging |

Endpoint perekaman memperluas `POST /v1/encounters/{id}/import-monitor`: impor sekali tetap ada, perekaman menambah impor berulang selama durasi tertentu.

**Job perekaman** (worker yang sama dengan outbox):

1. Tiap `interval_seconds`, ambil semua perekaman RUNNING.
2. Untuk tiap perekaman, ambil `monitor_readings` dari monitor sesi itu dengan `measured_at` di interval yang belum diproses.
3. Tulis ke `observations` dengan `ON CONFLICT DO NOTHING` pada kunci unik (VR-11); interval tanpa data menambah `gap_intervals`.
4. Bila `now() >= planned_end_at`, tutup sebagai COMPLETED dan tulis event.
5. Jalankan ulang untuk interval lama saat kiriman terlambat masuk (VR-10). Job harus idempoten.

Pembaruan layar: polling 5–10 detik untuk demo, lalu SSE dari outbox.

## Tampilan UI

### Detail Kasus: panel Perekaman vital (Dokter dan Alarm Center)

| Kondisi | Yang tampil |
| --- | --- |
| Belum ada sesi monitor | Info "Monitor belum dikonfirmasi Site Medic". Tombol Mulai rekam nonaktif dengan penjelasan. |
| Siap merekam | Nama monitor dan umur data terakhir; isian Durasi (menit) dengan pilihan cepat 15, 30, 60, 120 dan isian bebas; catatan opsional; teks "Direkam tiap 1 menit"; tombol Mulai rekam. |
| Sedang merekam | Status RUNNING, mulai pukul berapa dan oleh siapa, sisa waktu (hitung mundur) dan progres, jumlah titik terekam, jumlah celah; tombol Hentikan yang membuka isian alasan wajib. |
| Selesai atau dihentikan | Ringkasan: rentang waktu, durasi, titik terekam, celah, pelaku, alasan bila dihentikan; tautan "Lihat di grafik". |

Tombol hanya tampil untuk Dokter dengan penugasan aktif dan Alarm Center. Role lain melihat status saja.

### Detail Kasus: grafik dan tabel vital

- Pilihan rentang: 15 menit, 1 jam, 6 jam, sejak kasus dibuka, rentang khusus.
- Grafik per parameter (nadi, SpO₂, TD sistolik dan diastolik, laju napas, suhu), sumbu waktu sama.
- Area perekaman ditandai pita latar; titik manual dibedakan bentuknya; celah data ditampilkan putus, tidak disambung.
- Penanda kejadian: instruksi disahkan, tindakan dilaksanakan, mulai dan akhir perekaman.
- Tabel di bawah grafik: waktu ukur, parameter, nilai, satuan, sumber, perekaman, perekam.

### Detail Kasus: tab Riwayat (assessment)

- Garis waktu vertikal, terbaru di atas, filter rentang waktu dan jenis (Assessment, Keputusan dokter, Vital, Perekaman, Instruksi, Konfirmasi, Sesi monitor).
- Tiap item: ikon jenis, judul, waktu kejadian, waktu input bila beda, pelaku, status (Draft/Disahkan), tombol buka detail.
- Item yang dikoreksi menampilkan tautan ke addendum; instruksi lama bertanda "digantikan v2".
- Item vital ringkas (misalnya "Perekaman 60 menit · 58 titik · 2 celah"), dengan tautan ke grafik pada rentang yang sama.

### Site Medic (ponsel)

- Banner saat perekaman berjalan: "Perekaman vital berjalan · sisa 34 menit · jangan lepas monitor".
- Tombol Akhiri sesi monitor menampilkan peringatan bila ada perekaman berjalan, karena perekaman ikut berhenti.
- Tab Riwayat versi ringkas untuk kasus kapal sendiri.

## Koneksi langsung Contec HL7 (MLLP)

Keputusan client (12 Des 2026), dasar `docs/device_recording.pdf`:

- Monitor Contec adalah **client TCP**; di setting monitor diisi IP dan port **server kita**. Server tidak menarik data dari monitor.
- **Satu port** listener untuk semua monitor.
- IP monitor bisa berubah (dinamis); IP **didaftarkan di master device** dan bisa diganti Admin kapan saja.

> **Digantikan oleh `docs/specs/GATEWAY_CONTEC.md` (11 Des 2026), yang menang bila bertentangan.** Monitor mengirim MLLP (tanpa enkripsi, dibatasi firewall ke IP kapal) ke Gateway MEDSA; gateway mengenali kapal dari IP publik statis dan monitor dari MSH-4 (`gateway_vessel_ips`, `gateway_devices`, bukan `devices.ip_address`), menyimpan di antrean lokal, lalu meneruskan JSON ke `POST /v1/ingest/monitor` → `monitor_readings`. HL7-01..09, HL7-UAT, dan VR-17..19 di bawah hanya catatan sejarah.

| ID | Requirement |
| --- | --- |
| HL7-01 | Service listener terpisah dari API, stack Docker sendiri (`medsa-ingest`), bind `INGEST_LISTEN_HOST`:`INGEST_MLLP_PORT` di network internal; device menuju `INGEST_TLS_PORT` di Nginx (IG-01, IG-13). |
| HL7-02 | Framing MLLP: awal `0x0B`, akhir `0x1C 0x0D`; HL7 v2.4; frame > `INGEST_MAX_MESSAGE_BYTES` ditolak dan koneksi ditutup (IG-02). |
| HL7-03 | Master device: kolom `ip_address` (IP **publik** yang diharapkan, `inet`, boleh kosong), bisa diubah Admin; perubahan tercatat di audit. Admin melihat "IP terakhir" dan "terakhir kirim" dari `ingest_events` (IW-10). Tidak unik: beberapa monitor satu kapal bisa berbagi IP publik di balik NAT. |
| HL7-04 | Device dikenali **worker** (IW-03, IW-09): (1) `source_ref` dari header pesan (MSH-3/MSH-4, `TODO(VENDOR)`) = `devices.external_id`; (2) cadangan bila header tanpa serial: `source_ip` = `devices.ip_address`, hanya bila tepat satu device aktif memakai IP itu. Bila `ip_address` terisi dan tidak sama dengan `source_ip`: ditahan. Tidak dikenal, ambigu, atau IP beda: `HELD_UNKNOWN_DEVICE`, diproses ulang setelah Admin memperbaiki master (IW-06). |
| HL7-05 | OBX dipetakan ke vital (HR, BP sistol/diastol, SpO₂, RR, suhu) lalu masuk pipeline `monitor_readings` yang sama dengan `POST /v1/ingest/monitor-readings`. |
| HL7-06 | Dedup: `source_event_id` = device + `MSH-10` (Message Control ID). Kiriman ulang tidak membuat data ganda. |
| HL7-07 | ACK `MSA\|AA\|<MSH-10>` dikirim **setelah** pesan mentah tersimpan di `ingest_events` (bukan setelah `monitor_readings`). Kode ACK gagal ikut IG-05/IG-07. |
| HL7-08 | Log per koneksi dan pesan: IP sumber, device, `MSH-10`, status ingest. Isi pesan (data pasien) tidak ditulis ke log. |
| HL7-09 | Keamanan: port publik hanya TLS 1.2+ di Nginx (IS-09), firewall ke IP publik kapal bila statis (IS-05), mTLS bila device mendukung (IS-12). Port MLLP polos tidak pernah dibuka ke internet. VPN tidak wajib (D-7). |

## Kriteria penerimaan

| No | Skenario | Hasil yang diharapkan |
| --- | --- | --- |
| VR-UAT-01 | Dokter dengan penugasan aktif mengisi durasi 60 menit lalu Mulai rekam | RUNNING, berakhir 60 menit kemudian, event dan audit tercatat |
| VR-UAT-02 | Alarm Center memulai perekaman 30 menit | Berhasil, `started_role = ALARM_CENTER` |
| VR-UAT-03 | Site Medic, PJ Klinik, Admin, atau Viewer memanggil API mulai rekam | 403; tombol tidak tampil di UI |
| VR-UAT-04 | Dokter yang sudah dialihkan mencoba memulai rekam | 403 |
| VR-UAT-05 | Mulai rekam tanpa sesi monitor terkonfirmasi | 422 dengan pesan jelas |
| VR-UAT-06 | Dua user menekan Mulai rekam bersamaan untuk pasien yang sama | Satu berhasil, satu 409 |
| VR-UAT-07 | Durasi 0, negatif, atau melebihi batas | 422 |
| VR-UAT-08 | Durasi habis | COMPLETED otomatis; titik terekam = jumlah interval yang ada datanya |
| VR-UAT-09 | Dihentikan lebih awal tanpa alasan, lalu dengan alasan | Tanpa alasan 422; dengan alasan STOPPED |
| VR-UAT-10 | Monitor offline 10 menit di tengah perekaman | Tetap berjalan; 10 interval tercatat sebagai celah; grafik terputus di rentang itu |
| VR-UAT-11 | Kiriman HL7 yang sama dikirim ulang | Tidak ada rekaman ganda |
| VR-UAT-12 | Kiriman terlambat masuk setelah selesai, waktu ukur masih di rentang | Ikut terekam; ringkasan diperbarui |
| VR-UAT-13 | Site Medic mengakhiri sesi monitor saat perekaman berjalan | STOPPED otomatis dengan alasan sesi diakhiri |
| HL7-UAT-01 | Monitor dengan IP terdaftar mengirim ORU berisi SpO₂ dan NIBP | Tersimpan di `monitor_readings`, ACK `AA` dengan `MSH-10` yang sama |
| HL7-UAT-02 | Kirim dari monitor yang belum terdaftar | ACK `AA`; `ingest_events` status `HELD_UNKNOWN_DEVICE`; tidak masuk `monitor_readings` |
| HL7-UAT-03 | Admin ganti `ip_address` device, monitor kirim dari IP baru; lalu kirim dari IP lama | IP baru tersimpan ke device yang sama; IP lama `HELD_UNKNOWN_DEVICE` (`error_code = IP_MISMATCH`); setelah master diperbaiki dan diproses ulang, kiriman tertahan masuk `monitor_readings` |
| HL7-UAT-04 | Pesan dengan `MSH-10` sama dikirim ulang | ACK `AA`, tidak ada data ganda |
| HL7-UAT-05 | Dua monitor satu kapal (IP publik sama) kirim bersamaan ke port yang sama | Keduanya tersimpan ke device masing-masing |
| HL7-UAT-06 | Koneksi TCP polos atau TLS 1.0/1.1 ke port ingest | Ditolak Nginx, tidak ada baris di `ingest_events` |
| RA-UAT-01 | Dokter membuka tab Riwayat, filter 1 jam terakhir | Semua item 1 jam terakhir tampil berurutan, dengan waktu kejadian, waktu input, pelaku |
| RA-UAT-02 | Catatan dikoreksi dengan addendum | Catatan asli tetap tampil, bertaut ke addendum |
| RA-UAT-03 | Catatan Draft milik dokter lain | Tidak tampil kecuali untuk penulis dan PJ Klinik |
| RA-UAT-04 | Admin atau Viewer membuka riwayat | 403 |
| RA-UAT-05 | Pembukaan riwayat | Tercatat di audit |

## Daftar pekerjaan

Estimasi hari kerja satu orang, urut dependensi.

| ID | Pekerjaan | Lapisan | Tergantung | Estimasi |
| --- | --- | --- | --- | --- |
| VR-01 | Migrasi: `monitor_sessions`, `vital_recordings`, kolom `recording_id` dan `bucket_start` di `observations`, indeks dan constraint | Database | — | 1 |
| VR-02 | Konfigurasi perekaman (batas durasi, interval, aturan nilai) dan seed nilai awal | Backend | VR-01 | 0,5 |
| VR-03 | State machine perekaman (START, COMPLETE, STOP, AUTO_STOP) dan unit test | Backend | — | 1 |
| VR-04 | API sesi monitor: mulai dan akhiri, termasuk auto-stop perekaman | Backend | VR-01, VR-03 | 1 |
| VR-05 | API perekaman: mulai, hentikan, daftar; cek role, penugasan aktif, cakupan kapal | Backend | VR-03, VR-04 | 1,5 |
| VR-06 | Job perekaman: salin per interval, celah, penutupan otomatis, proses ulang kiriman terlambat, idempoten | Backend | VR-05 | 2 |
| VR-07 | API deret waktu vital dengan filter rentang dan ringkasan per menit | Backend | VR-01 | 1 |
| VR-08 | API riwayat gabungan dengan filter, paging, aturan Draft, audit akses | Backend | VR-01 | 2 |
| VR-09 | Event kasus dan audit untuk semua aksi baru | Backend | VR-05 | 0,5 |
| VR-10 | UI panel Perekaman vital: input durasi, mulai, hitung mundur, hentikan dengan alasan | Frontend | VR-05 | 2 |
| VR-11 | UI grafik dan tabel vital dengan pita perekaman, celah, penanda kejadian | Frontend | VR-07 | 2,5 |
| VR-12 | UI tab Riwayat: garis waktu, filter, tautan addendum dan versi instruksi | Frontend | VR-08 | 2 |
| VR-13 | UI Site Medic: konfirmasi dan akhiri sesi monitor, banner perekaman | Frontend | VR-04 | 1 |
| VR-14 | Simulator Contec: skenario perekaman, offline, kiriman ulang, kiriman terlambat | Uji | VR-06 | 1 |
| VR-15 | Uji integrasi dan UAT VR-UAT-01 s.d. RA-UAT-05 dengan bukti per ID | Uji | Semua | 2 |
| VR-16 | Perbarui mockup, ERD di Rancangan Teknis, dan kontrak OpenAPI | Dokumen | — | 1 |
| VR-17 | Migrasi `devices.ip_address` + form Admin master device (HL7-03), kolom IP terakhir/terakhir kirim (`INGEST_GATEWAY.md` §10 tugas 1b) | Database, Backend, Frontend | — | 1 |
| VR-18 | Ingest Gateway + worker HL7: `INGEST_GATEWAY.md` §10 tugas 1–6 | Backend, Infra | sampel pesan Contec (tugas 6) | lihat §10 |
| VR-19 | Deploy: sertifikat, firewall IP kapal, tujuan di device; UAT HL7-UAT-01..05 dengan monitor uji (`INGEST_GATEWAY.md` §10 tugas 9) | Infra, Uji | VR-18, jawaban vendor + infra | 1 |

Total sekitar 22 hari kerja satu orang; backend dan frontend bisa paralel setelah VR-05 dan VR-07 selesai.

Pemetaan backlog: VR-01 s.d. VR-06, VR-13, VR-14 termasuk P0.05 (telemetri Contec); VR-07, VR-08, VR-11, VR-12 termasuk P0.03 (pasien dan RME); hak akses dokter di VR-05 terkait P0.04.

## Pertanyaan terbuka

| No | Pertanyaan | Pihak | Usulan sementara |
| --- | --- | --- | --- |
| 1 | Interval perekaman ke RME | PJ Klinik | 1 menit |
| 2 | Batas min/maks durasi | PJ Klinik dan tim operasi | 5–240 menit |
| 3 | Nilai per interval: terakhir atau rata-rata | PJ Klinik | Nilai terakhir |
| 4 | ~~Apakah Alarm Center boleh melihat riwayat assessment lengkap~~ | PJ Klinik | **Diputuskan 9 Des: ya** (K-3) |
| 5 | Apakah perekaman boleh diperpanjang tanpa berhenti | PJ Klinik | Belum; user memulai perekaman baru setelah selesai |
| 6 | Apakah Site Medic juga boleh memulai perekaman, misalnya saat dokter belum menerima | PJ Klinik dan tim operasi | Tidak (hanya Dokter dan Alarm Center) |
| 7 | Berapa lama `monitor_readings` mentah disimpan di luar RME | PJ Klinik dan Pertamina | Ikut kebijakan retensi yang belum ditetapkan |
| 8 | ~~Jalur jaringan monitor ke server~~ | Client / vendor | **Diputuskan 10 Des:** internet + TLS langsung ke Ingest Gateway, tanpa instalasi di kapal, VPN tidak wajib (`INGEST_GATEWAY.md` D-7) |
| 9 | Sampel pesan Contec asli (OBX SpO₂/NIBP, isi `MSH-3`/`MSH-4`) untuk mapping kode vital dan ID unik monitor | Client / vendor | Menunggu hasil Langkah 5 `device_recording.pdf` |
