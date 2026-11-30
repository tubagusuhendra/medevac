# Rancangan Teknis MEDSA Kapal Pertamina

Nov 29, 2026 · @bagus

Dokumen ini merangkum rancangan teknis aplikasi MEDSA Kapal Pertamina berdasarkan dokumen Handoff Programmer (19 November 2026): istilah, alur kerja, ERD, state machine, alur pendukung, stack, mockup, dan keputusan yang masih terbuka.

## Istilah

| Istilah | Arti dalam proyek ini |
|----|----|
| Data sintetis | Data buatan (pasien, kapal, kasus fiktif) untuk pengembangan dan uji di staging. Bukan hasil pengukuran. Data pasien nyata baru dipakai setelah kewenangan dan kerahasiaan disetujui. |
| Vital manual | Tanda vital (TD, nadi, SpO₂, suhu, laju napas) yang diketik Site Medic, bukan dikirim alat. Disimpan dengan source_type = MANUAL. Dipakai di Tahap 1 dan tetap jadi cadangan saat monitor offline. |
| Contec | Merek patient monitor di kapal yang mengirim hasil ukur dalam format HL7 (langsung atau lewat gateway). |
| GPS | Perangkat pelacak posisi kapal: ID perangkat, koordinat, waktu rekam. Dipakai untuk peta armada dan titik jemput. |
| Medevac | Medical evacuation: memindahkan pasien dari kapal ke rumah sakit di darat. |
| Aktivasi medevac | Keputusan resmi pejabat berwenang untuk menjalankan evakuasi setelah dokter merekomendasikan. Dicatat Alarm Center; sistem tidak pernah menyetujui otomatis. |
| Alarm Center | Pusat koordinasi di darat: menerima laporan, membuka kasus, menugaskan dokter, mengoordinasikan medevac, menutup kasus. "Medevac Alarm Center" di dokumen sumber adalah label "Medevac" diikuti kalimat tentang Alarm Center, bukan unit tersendiri. |
| Kasus (Case) | Satu kejadian darurat untuk koordinasi operasional. |
| Encounter | Satu episode pelayanan medis untuk satu pasien dalam satu kasus (RME). |

## Gambaran aplikasi dan alur kerja

Aplikasi ini adalah sistem koordinasi kasus medis darurat dari kapal, ditambah rekam medis elektronik (RME) dan pelacakan kapal. Aplikasi ini bukan dashboard pemantauan semua kru: data pasien baru muncul saat ada laporan sakit atau cedera.

- **Berbasis kasus.** Kru yang sehat tidak tercatat.

- **Contec dipakai saat ada pasien.** Data monitor ditahan di staging dan baru masuk ke RME setelah Site Medic mengonfirmasi pasien dan monitor.

- **GPS berjalan terus.** Peta armada aktif walaupun tidak ada kasus; posisi saat laporan disimpan sebagai snapshot.

- **Sistem tidak memberi keputusan medis.** Diagnosis, tindakan, dan evakuasi diputuskan dokter dan pejabat; aplikasi mencatat siapa, kapan, dan apa.

- **Satu aplikasi, enam tampilan** sesuai role.

![Alur kerja satu kasus](schema/alur-kerja-kasus.png)

1.  **Laporan masuk.** Site Medic mengirim Lapor Cepat atau menelepon Alarm Center. Sistem mencatat waktu laporan, nomor balik, dan ringkasan; kapal yang belum jelas ditandai belum terkonfirmasi.

2.  **Kasus dibuka.** Alarm Center memastikan kapal, membuat kasus baru atau menautkan ke kasus aktif, lalu satu operator menjadi PIC. Posisi GPS saat itu disimpan.

3.  **Assessment dan vital.** Site Medic mendaftarkan pasien (tetap atau sementara), mengisi keluhan dan pemeriksaan, lalu memakai vital Contec yang terkonfirmasi atau mengetik manual.

4.  **Konsultasi dokter.** Alarm Center menugaskan dokter jaga; kalau tidak merespons, dialihkan ke cadangan. Dokter mencatat diagnosis, instruksi, dan keputusan.

5.  **Ditangani di kapal** (instruksi dikonfirmasi dan dilaksanakan Site Medic) **atau medevac** (rekomendasi, persetujuan pejabat, aset, RS, penjemputan, serah terima).

6.  **Penutupan.** Kasus operasional ditutup terpisah dari RME; catatan yang masih draft tetap muncul di antrean PJ Klinik.

Prinsip yang berlaku di semua tabel: setiap kejadian dicatat dengan pelaku dan waktunya, dan waktu kejadian disimpan terpisah dari waktu input.

## Peran dan hak akses

Hak akses dicek di backend berdasarkan role, cakupan kapal (user_role_scopes), dan penugasan kasus, termasuk pada API, pencarian, peta, lampiran, laporan, dan ekspor.

| Role | Hak utama | Cakupan dan batas | Menu di aplikasi |
|----|----|----|----|
| Site Medic | Lapor Cepat, assessment, vital, tindakan, konfirmasi instruksi | Kapal penugasan dan kasus aktif yang relevan | Aplikasi ponsel (Lapor Cepat, Assessment) |
| Alarm Center | Terima telepon, ambil kasus, tugaskan dokter, koordinasi medevac, tutup kasus | Antrean kapal yang ditetapkan, info klinis seperlunya | Antrean kasus, Peta armada, Serah terima shift, Dashboard SLA |
| Dokter MEDSA | Terima konsultasi, catat dan sahkan keputusan, rekomendasikan medevac | Kasus penugasan dan riwayat relevan; utama, cadangan, spesialis satu role | Konsultasi dokter, Kelengkapan RME |
| PJ Klinik | Kelola jadwal dan kewenangan klinis, tinjau kelengkapan RME | Sesuai kewenangan supervisi; pengesahan tetap atas nama penulis | Konsultasi dokter, Kelengkapan RME, Dashboard SLA, Master data |
| Admin Sistem | Kelola akun, role, kapal, perangkat, konfigurasi, backup | Akses baca isi RME ditolak secara default | Master data, Integrasi perangkat, Pengguna dan role, Jejak audit |
| Viewer Pertamina | Lihat status kasus, progres medevac, rekap SLA | Tanpa identitas pasien dan isi klinis; peta nonaktif sampai disetujui | Dashboard SLA |

Pengguna dengan beberapa cakupan memilih konteks kerja secara eksplisit (FR-01). Setelah kasus dialihkan, dokter lama kehilangan akses tulis ke kasus itu.

## ERD dan kamus data

Database PostgreSQL 16 dengan UUID sebagai PK, timestamptz (UTC) untuk semua waktu, dan tabel event yang hanya boleh ditambah (append-only). Keputusan yang sudah diambil: satu pasien per kasus, isi formulir klinis tetap JSONB dengan status yang jelas, serta master RS rujukan dan aset evakuasi.

| ID | Tabel | Arti |
|----|----|----|
| Vessel ID | vessels | Kapal; identitasnya tetap walaupun alat dipindah |
| Case ID | cases | Satu kejadian darurat untuk koordinasi operasional |
| Patient ID | patients | Kru yang sakit atau cedera |
| Encounter ID | encounters | Satu episode pelayanan medis pasien dalam satu kasus |

### Master dan akses

![ERD master dan akses](schema/erd1.png)

- Penempatan alat dicari berdasarkan **waktu data direkam**, sehingga data lama tetap ikut kapal yang benar. Periode penempatan alat yang sama tidak boleh tumpang tindih.

- Role aktif ditentukan oleh user_role_scopes, bukan oleh kolom di users.

### Kasus dan klinik

![ERD kasus dan klinik](schema/erd2.png)

- intake_reports menyimpan tiga waktu: dilaporkan, diterima sistem, diinput.

- Ambil Kasus memperbarui cases dan menulis case_events dalam satu transaksi; operator kedua mendapat 409.

- Satu kasus = satu encounter (constraint unik). Kejadian dengan dua korban dibuka sebagai dua kasus yang ditautkan lewat related_case_id.

- Catatan SIGNED dikunci oleh trigger; koreksi lewat addendum yang wajib beralasan. Catatan baru bisa disahkan bila completeness = COMPLETE terhadap JSON Schema formulir.

### Perangkat dan medevac

![ERD perangkat dan medevac](schema/erd3.png)

- Status ingest_events: DITERIMA, DUPLIKAT, GAGAL_VALIDASI, PERANGKAT_TIDAK_DIKENAL, DITINJAU, DIABAIKAN. Data alat tak dikenal ditahan lalu diproses ulang setelah alat didaftarkan.

- Posisi terbaru = measured_at terbesar; kiriman terlambat mengisi jejak tanpa menimpa posisi terbaru.

- RS dan aset yang dihubungi dicatat per percobaan; penolakan wajib beralasan; hanya satu RS terpilih per medevac dan satu aset terpilih per leg. Ketersediaan aset dicatat per kasus, bukan di master.

### Tabel tambahan dari diskusi

| Tabel | Isi | Alasan |
|----|----|----|
| referral_facilities, referral_facility_contacts | Master RS: kode, jenis, lokasi, IGD, helipad, kemampuan layanan, kontak | Master tujuan rujukan belum ada di kamus |
| asset_operators, asset_operator_contacts, transport_assets | Operator dan aset: mode, registrasi, pangkalan, level medis BLS/ALS, kapasitas, jangkauan, kemampuan malam | Master aset evakuasi belum ada di kamus |
| medevac_destinations, medevac_assets | RS dan aset yang dihubungi per medevac, termasuk alternatif dan ETA | UAT 06 dan BP-12 |
| form_templates | Template formulir berversi dengan JSON Schema; DRAFT/ACTIVE/RETIRED, disetujui PJ Klinik | Isian wajib bisa berubah tanpa migrasi |
| case_stage_metrics | Hasil SLA per kasus per tahap: mulai, selesai, jeda, durasi, status, versi aturan | Dashboard SLA (P0.09) |
| sla_reviews | Penyebab keterlambatan, PIC koreksi, tenggat | BP-16 |
| shift_handovers, shift_handover_items | Serah terima shift dan kasus yang diserahkan beserta konfirmasinya | BP-02 |

Kolom baru di tabel yang ada: time_source (SISTEM, DILAPORKAN, PERKIRAAN) pada tabel event, verified_at/verified_by pada device_assignments, dan completeness, validation_errors, form_template_id, addendum_reason pada clinical_notes. Tabel pendukung lain tetap seperti dokumen sumber: ref_codes, sla_rules, audit_events, outbox_events, attachments.

## State machine

Tiga state machine mengatur transisi status: kasus, penugasan dokter, dan medevac. Semuanya dijalankan backend di dalam satu transaksi: kunci baris, baca kondisi terkini, validasi transisi, perbarui status, tulis event, audit, dan outbox. Error dipetakan ke 403 (role tidak berwenang), 409 (konflik, misalnya PIC sudah ada), dan 422 (transisi, field wajib, atau prasyarat). Setiap transisi menyimpan waktu kejadian (event_at) terpisah dari waktu input (entered_at).

### Kasus (semua aksi oleh Alarm Center)

![State machine kasus](schema/sm-kasus.png)

| Aksi | Wajib / syarat |
|----|----|
| VERIFY_VESSEL | vessel_id |
| CLAIM | Belum ada PIC; kalau sudah ada, 409 |
| TAKEOVER | Alasan; untuk serah terima shift, timer tidak diulang |
| CHANGE_PRIORITY | Prioritas baru dan alasan |
| MARK_READY | Hanya PIC; tidak ada medevac berjalan; konsultasi dokter selesai (sementara, menunggu SOP) |
| CLOSE | Alasan dan keputusan tindak lanjut; catatan klinis draft tidak menghalangi |
| REOPEN, RESUME | Alasan |

### Penugasan dokter

![State machine penugasan dokter](schema/sm-penugasan-dokter.png)

Hanya satu dokter aktif per kasus. REASSIGN wajib alasan dan dokter pengganti; penugasan baru dibuat di transaksi yang sama, dan penugasan lama tetap tersimpan.

### Medevac

![State machine medevac](schema/sm-medevac.png)

- Keputusan pejabat dicatat Alarm Center dengan nama pemberi keputusan dan kanal. Dokter tidak bisa mencatat persetujuan (403).

- Ditolak wajib alasan dan instruksi tindak lanjut; tertunda wajib alasan, PIC tindak lanjut, dan tenggat.

- CONFIRM_ASSET hanya bisa bila titik jemput dikonfirmasi, aset leg 1 dipilih, dan RS tujuan dipilih.

- RECORD_PICKUP oleh Site Medic, atau Alarm Center bila dilaporkan lewat telepon. HANDOVER wajib nama penerima dan bukti.

- Usulan: status DIBATALKAN (sebelum penjemputan) untuk pasien yang stabil setelah persetujuan; belum ada di dokumen sumber.

## Alur pendukung

### Perhitungan SLA

SLA tidak dicatat manual dan tidak disimpan sebagai timer berjalan. SLA dihitung ulang dari event yang sudah ada, sehingga data yang diinput belakangan otomatis memperbaiki hasilnya. Tahap dan targetnya di bawah ini usulan; target menunggu persetujuan tim operasi dan Pertamina.

| Kode | Mulai | Selesai | Tidak Berlaku bila |
|----|----|----|----|
| S1 | Laporan diterima sistem | Kasus diambil PIC | — |
| S2 | Kasus diambil PIC | Dokter pertama ditugaskan | Kasus tidak butuh dokter |
| S3 | Dokter pertama ditugaskan | Ada dokter yang menerima | Tidak ada penugasan |
| S4 | Dokter menerima | Instruksi pertama disahkan | Tidak ada instruksi |
| S5 | Instruksi disahkan | Diterima Site Medic | Tidak ada instruksi |
| M1–M5 | Rekomendasi → keputusan → aset → dijemput → tiba → serah terima | — | Tidak ada medevac |
| R1 | Kasus ditutup | Semua catatan klinis disahkan | — |

- **Status per tahap:** Tercapai, Terlambat, Berjalan, Tidak Berlaku (tahap tidak dijalani), Tidak Terukur (waktu mulai atau selesai berstatus PERKIRAAN).

- **Jeda:** misalnya medevac Tertunda karena cuaca; lamanya dicatat terpisah dan tidak dihitung terlambat. Event jeda dan lanjut diatur di sla_rules.

- **Prioritas:** target mengikuti prioritas saat tahap dimulai.

- **Shift dan PIC** tidak memengaruhi perhitungan.

- **Proses:** setiap event masuk outbox → worker menghitung ulang case_stage_metrics untuk kasus itu → job berkala menandai tahap berjalan yang lewat target → dashboard dan /v1/reports/sla membaca tabel ini (untuk Viewer tanpa identitas pasien).

### Serah terima shift (BP-02)

1.  Operator yang selesai shift membuka Serah terima shift; sistem mengumpulkan kasus aktif dengan PIC dirinya, tindakan tertunda per kasus, dan dokter jaga berikutnya dari duty_shifts.

2.  Operator memilih penerima, menulis catatan per kasus dan catatan umum, lalu menyerahkan (status DISERAHKAN).

3.  Penerima mengonfirmasi per kasus. Kasus yang diterima menjalankan TAKEOVER secara atomik; yang ditolak tetap pada PIC lama dengan alasan. Status akhir DITERIMA atau SEBAGIAN.

4.  Timer kasus tetap berjalan. Satu kasus hanya boleh ada di satu serah terima yang masih terbuka.

5.  Operator yang pulang tanpa serah terima digantikan lewat TAKEOVER langsung dengan alasan. Site Medic memakai tabel yang sama dengan cakupan satu kapal.

### Data perangkat

- **Alur:** kiriman masuk ingest_events → dedup dengan source_event_id → dicocokkan ke penempatan alat berdasarkan waktu ukur → Contec ke monitor_readings (staging), GPS ke vessel_positions.

- **Contec ke RME:** hanya setelah Site Medic mengonfirmasi pasien dan monitor; disalin ke observations dengan source_type = DEVICE.

- **Alat tak dikenal:** data ditahan; Admin mendaftarkan atau menautkan alat, lalu kiriman diproses ulang. Admin hanya melihat kode ukur, bukan nilai vital.

- **Pendaftaran alat (BP-01):** penempatan baru menunggu verifikasi sampai kiriman valid pertama dikonfirmasi Site Medic.

- **Simulator:** script yang mengirim HL7 dan GPS palsu, termasuk kiriman ganda, terlambat, alat salah kapal, dan putus koneksi, supaya integrasi tidak menunggu alat fisik.

### Instruksi dokter berversi

Instruksi terikat ke catatan yang sudah disahkan. Perubahan instruksi dibuat lewat addendum, lalu versi baru menggantikan versi lama (versi lama tetap tersimpan). Site Medic hanya melihat versi terakhir yang sah dan mengonfirmasi ulang setiap versi baru; waktu diterima dan dilaksanakan dicatat terpisah.

### Penggabungan identitas pasien

Pasien dengan identitas sementara dicocokkan ke identitas tetap oleh PJ Klinik atau petugas berwenang, dipilih manual (tidak pernah otomatis dari kesamaan nama), dengan alasan dan dasar verifikasi. Encounter dan datanya dipindah; identitas sementara ditandai "digabung ke" dan tercatat di audit.

### Notifikasi dan eskalasi

Dokter diberi tahu saat ditugaskan lewat outbox_events. Bila belum menerima dalam batas waktu SOP, Alarm Center mendapat peringatan dan mengalihkan ke dokter cadangan. Kegagalan notifikasi dipantau sebagai metrik operasional.

### Gangguan dan rekonsiliasi

Lapor Cepat disimpan di ponsel saat tidak ada sinyal dan dikirim dengan kunci idempotensi. Alarm Center bisa mencatat laporan lewat radio. Waktu kejadian, diterima, dan input selalu terpisah; laporan ganda ditautkan manual oleh operator.

### Ringkasan rujukan dan laporan

Ringkasan klinis untuk RS penerima adalah catatan jenis RINGKASAN_RUJUKAN; setiap pembukaan atau ekspornya dicatat sebagai pengungkapan data. Laporan dibuat sebagai query terpisah per role, bukan kolom yang disembunyikan di UI, dan setiap ekspor tercatat di audit.

### Non-fungsional (P0.10)

Produksi khusus Pertamina (database, lampiran, backup, akses admin terpisah); log dengan ID korelasi tanpa data pasien; backup dengan uji restore (UAT 10); pemantauan usia GPS, kegagalan ingest, dan antrean notifikasi; lampiran di object storage dengan klasifikasi, checksum, dan otorisasi sebelum unduh.

## Stack dan urutan implementasi

Backend Python, UI React, database PostgreSQL.

| Lapisan | Pilihan | Alasan |
|----|----|----|
| API | FastAPI + Pydantic v2 | OpenAPI otomatis, sesuai kewajiban kontrak API di dokumen sumber |
| ORM dan migrasi | SQLAlchemy 2 + Alembic | Migrasi yang bisa diulang; migrasi 002 dan 003 menjadi revisi di atas 001 |
| Validasi formulir | jsonschema | Mengisi completeness dan validation_errors |
| HL7 Contec | python-hl7 atau hl7apy | Mengurai pesan dari monitor |
| Job latar | Worker + outbox_events | Notifikasi, pengiriman ulang, hitung SLA |
| UI | React + TypeScript, TanStack Query, React Hook Form | Form klinis dirender dari JSON Schema |
| Peta | MapLibre GL atau Leaflet | Peta armada dan jejak |
| Auth | OIDC (misalnya Keycloak) | Satu sumber login; hak akses tetap dicek di backend |

**Struktur backend:** api (endpoint dan validasi), services (transaksi dan state machine), domain (state machine), repositories (query), integrations (HL7 dan GPS). Frontend dibagi per role: Site Medic mobile-first, role lain desktop.

**Pola setiap aksi:** UI mengirim aksi → API cek login dan role untuk kapal itu → service mengunci baris dan membaca kondisi → state machine memvalidasi → status diperbarui dan event ditulis → audit dan outbox → commit → UI menampilkan status baru.

**Pembaruan layar:** polling 5–10 detik untuk demo Tahap 1, lalu SSE dari outbox sebelum pilot.

**Urutan kerja:**

1.  Fondasi (P0.01, P0.10): repo, docker-compose, migrasi 001–003, seed sintetis (5 kapal, 6 role, dokter utama dan cadangan, 2 alat per kapal, RS dan aset), login, middleware hak akses dan audit.

2.  Alur demo Tahap 1 (P0.02–P0.04): telepon masuk, buka dan ambil kasus, pasien, vital manual, penugasan dokter, catatan, pengesahan, instruksi, konfirmasi Site Medic.

3.  Simulator perangkat, paralel dengan langkah 2.

4.  Tahap 2 (P0.05–P0.09): Contec dan GPS, medevac, serah terima shift, rekonsiliasi offline, dashboard SLA.

5.  Persiapan pilot: UAT 01–10 dengan bukti uji per ID backlog.

**Definisi selesai per tiket:** demo dengan ID backlog, test yang mencakup skenario UAT terkait, dan bukti uji tanpa data pasien.

**File yang sudah dibuat:** migrasi 002_rujukan_formulir_satu_pasien.sql dan 003_master_aset_evakuasi.sql (diuji di PostgreSQL 16), serta modul state_machines.py dengan 22 unit test yang lulus.

## Mockup layar

Sebelas layar mockup ada di canvas [Mockup Form MEDSA Kapal Pertamina](https://claude.ai/artifact/WUYrNbNsLWKioVVfTNY4Yo). Layar desktop memakai menu samping kiri bersama yang isinya disaring per role.

| No | Layar | Role | Isi utama |
|----|----|----|----|
| 1 | Antrean dan catat telepon masuk | Alarm Center | Antrean kasus, saran kapal dari nomor, tautkan atau buat kasus, simpan dan ambil kasus |
| 2 | Lapor Cepat | Site Medic (ponsel) | Kondisi, jenis kejadian, keluhan, waktu kejadian, nomor balik |
| 3 | Assessment dan vital | Site Medic (ponsel) | Identitas tetap atau sementara, konfirmasi monitor Contec, vital dengan sumber dan waktu, vital manual |
| 4 | Detail Kasus dan catatan dokter | Dokter | Empat status terpisah, snapshot posisi, form keputusan dokter Draft/Belum lengkap, instruksi |
| 5 | Koordinasi medevac | Alarm Center | Tahapan, keputusan pejabat, titik jemput, RS tujuan, aset per leg, prasyarat konfirmasi |
| 6 | Serah terima shift | Alarm Center | Kasus aktif, tindakan tertunda, catatan per kasus, dokter jaga berikutnya |
| 7 | Dashboard operasional dan SLA | Viewer Pertamina | Ringkasan, capaian per tahap, keterlambatan dengan PIC koreksi dan tenggat |
| 8 | Tinjauan data perangkat | Admin Sistem | Kesehatan alat per kapal, kiriman bermasalah, daftarkan alat dan proses ulang |
| 9 | Peta armada | Alarm Center | Posisi lima kapal, status kesegaran data, jejak, snapshot laporan, titik jemput |
| 10 | Kelengkapan RME dan identitas | PJ Klinik | Catatan belum disahkan, penggabungan identitas, riwayat addendum dan versi instruksi |
| 11 | Master data RS rujukan | Admin Sistem | Daftar RS dan form ubah RS; pola yang sama untuk master lain |

Prioritas Merah/Kuning/Hijau di mockup adalah asumsi karena dokumen sumber belum menetapkan kode prioritas. Nama kapal, RS, dan petugas masih placeholder.

## Keputusan terbuka

Keputusan berikut bukan wewenang programmer, tetapi menahan sebagian pekerjaan.

| Pihak | Yang perlu diputuskan | Berdampak ke |
|----|----|----|
| Tim operasi (SOP) | Batas waktu respons dokter sebelum dialihkan | Eskalasi, SLA S3 |
| Tim operasi (SOP) | Syarat kasus siap ditutup | Guard MARK_READY |
| Tim operasi (SOP) | Siapa yang boleh membuka kembali kasus (Alarm Center saja atau juga PJ Klinik) | Aksi REOPEN |
| Tim operasi dan Pertamina | Pejabat yang berwenang mengaktifkan medevac dan kanal yang sah | Pencatatan persetujuan |
| Tim operasi dan Pertamina | Apakah status medevac DIBATALKAN dipakai | State machine medevac |
| Tim operasi dan Pertamina | Kode prioritas (misalnya Merah/Kuning/Hijau) | Antrean, target SLA |
| Tim operasi dan Pertamina | Target SLA per tahap dan prioritas, serta aturan jeda | sla_rules, dashboard |
| Tim operasi dan Pertamina | Kanal cadangan saat aplikasi atau sinyal terganggu | Alur rekonsiliasi |
| PJ Klinik | Isian wajib per formulir, mekanisme pengesahan, addendum | JSON Schema form_templates |
| PJ Klinik | Siapa yang boleh membuka dan mengirim ringkasan rujukan | Pengungkapan data |
| PJ Klinik | Cakupan interoperabilitas RME | Integrasi produksi |
| Vendor perangkat | Format HL7 Contec, metode koneksi, mekanisme ACK, ID kejadian untuk dedup | Integrasi P0.05 |
| Vendor perangkat | Protokol GPS, interval kirim, field opsional | Integrasi P0.06, ambang Data Lama |
| Pertamina | Akses peta dan jejak GPS untuk Viewer | Hak akses, menu |
| Pertamina | Masa retensi data dan target backup/pemulihan | Operasional P0.10 |
| PIC proyek | Daftar lima kapal, kontak resmi, pemetaan alat fisik | Seed produksi |
