# REQUIREMENTS.md — MEDSA Kapal Pertamina (Medevac)

Requirement fungsional dan non-fungsional lengkap, urut dari **Role** sampai **Admin**. Untuk Claude Code: baca bersama `CLAUDE.md`, `TECHNICAL.md`, `SPRINT.md`.

- Prototipe yang bisa diklik: https://claude.ai/artifact/7YF5MF6Bftdpq7t5G8PcvN (artboard Main = alur penuh, AlurStatus = diagram).
- Web referensi alur: https://case-medic-flow.vercel.app (Roles, Site Medic, Alarm Center, Doctor, Monitor, Reports, Admin).

## 0. Cara membaca

| Tag | Arti |
| --- | --- |
| `[RT]` | Dari Rancangan Teknis (29 Nov 2026) |
| `[MK]` | Dari Mockup Form (11 layar) |
| `[WEB]` | Dari web referensi case-medic-flow |
| `[TECH]` | Dari `TECHNICAL.md` / `SPRINT.md` |
| `[USULAN]` | Tambahan dari desain ini, **belum disetujui**; implementasi di belakang flag config dan dicatat di Keputusan terbuka |
| `S1` | Masuk sprint 30 Nov – 11 Des 2026 |
| `S2+` | Sprint berikutnya (menu disembunyikan dulu) |
| `K` | Tertahan keputusan terbuka (§14) |

### 0.1 Acuan utama (berlaku sejak 3 Des 2026)

**Source of truth = web https://case-medic-flow.vercel.app (mulai dari `/site-medic`).** Bila requirement lain di dokumen ini, Rancangan Teknis, atau mockup lama bertentangan dengan perilaku web, **ikuti web**. Temuan rinci ada di §15; aturan inti yang diambil langsung dari kode web:

| Aturan | Isi (dari web) |
| --- | --- |
| Status | `New`, `Assigned`, `Pending Information`, `Escalated`, `In Progress`, `Resolved`, `Closed`. "Info Returned" = status `New` + flag `infoReturnedAt`. |
| Workflow dari status | New / Pending Information → Assessment Masuk; Assigned → Alarm Center Review; Escalated → Clinical Decision; In Progress → Evacuation Coordination (atau Hospital Handover bila sudah); Resolved → Alarm Center Review (bila resolve dari review) atau Hospital Handover; Closed → Closed. |
| Bisa diedit Site Medic | Hanya bila status `Pending Information`, atau status `New` dengan workflow Assessment Masuk (draft). Selain itu tampil "Case ini tidak dapat diedit (status: X)". |
| Draft baru | Nomor `MED-2026-NNNNNN` (urut), default P3 Medium, Observasi, Trauma, status New. |
| Submit Site Medic | Draft → masuk antrean AC. Dari Pending Information → status New + infoReturned ("Resubmit Assessment"). |
| Buka case di AC | Status New otomatis di-claim → Assigned ("Claim Case"); bila infoReturned → Assigned ("Acknowledge Info Return"). |
| Tombol utama header AC | New: "Start review (claim)"; Assigned/info returned: "Apply review decision"; Pending Information: "Waiting on Site Medic"; Escalated: "Open Doctor workspace"; In Progress: "Coordinate evacuation"; Resolved: "Close case"; Closed: "Case closed". |
| Keputusan Alarm Center | Resolve by Alarm Center → Resolved; Request More Information → Pending Information; Escalate to Specialist Doctor → Escalated (wajib Assigned Doctor; evakuasi Belum Dimulai → Menunggu Keputusan Klinis); Proceed to Evacuation Coordination → In Progress (evakuasi → Evakuasi Diminta). Close Case hanya saat Resolved. |
| Keputusan dokter | Submit to Alarm Center → In Progress, workflow Evacuation Coordination; evakuasi → Evakuasi Diminta bila ada rekomendasi evakuasi. |
| Evakuasi | Update Evacuation Status mencatat status (8 nilai); Confirm Hospital Handover → Serah Terima Selesai, kasus Resolved. |
| Critical | (P1 atau severity Kritis) dan keputusan klinis belum dikirim. |
| SLA (menit dari dibuat; Review dari update terakhir) | Response 30, Review 15, Decision 30, Evac 60, Handover 120. SLA Breach bila Response/Review/Decision/Evac < 0. |
| Urutan | Priority P1 > P2 > P3 > P4; Severity Kritis > Observasi > Stabil. |
| Audit action | Claim Case, Acknowledge Info Return, Alarm Decision, Escalate, Resubmit Assessment, Submit Clinical Decision, Update Evacuation, Update Status, Close Case. |
| Data kasus | caseNumber, source, createdBy, createdAt, updatedAt, status, workflow, priority, severity, classification, patient{name, employeeId, company, age, hasAllergies, allergies, hasMedications, medications, pastHistory, lastMeal, events}, vital{hr, bp, spo2, rr, temp, ekg[6]}, geo{siteName, facilityType, lat, lng, accuracy, source, timestamp}, field{time, condition, chronology, envRisk, evacAccess}, review{classification, priority, severity, caseType, decision, reviewNotes, initialHandling, needMoreInfoNotes, escalationReason, assignedDoctor, notesForDoctor, notesForSiteMedic, closureNotes}, clinical{clinicalNotes, remoteExam, diagnosisUtama, diagnosisBanding, riskLevel, emergencyClassification, medicationInstruction, dose, adminMethod, drugSafety, executionInstruction, monitoringInstruction, stabilizationInstruction, evacuationRecommendation, hospitalReferralRecommendation, priorityNotes, submitted}, evacuation{status, type, from, to, hospital, hospitalContact, eta, pic, notes}, workLog[{timestamp, user, role, type, notes}], timeline[{timestamp, user, message}], audit[{timestamp, user, role, action, field, previous, next}]. |
| **Grafik device = TODO** | Live Patient Monitor, Patient Monitor dashboard, bar Live monitor di AC, Telemedicine strip, Monitor DB di Admin: dibuat placeholder TODO dulu (menunggu integrasi Contec HL7 / db_monitor). Snapshot vital per kasus (HR, BP, SpO₂, RR, Temp, EKG 6 channel) tetap diisi manual. |

Requirement bertanda `[RT]`/`[MK]` yang tidak ada di web (mis. pilih konteks kapal, CLAIM 409, persetujuan pejabat medevac, serah terima shift, PJ Klinik, Viewer) tetap dicatat sebagai **kandidat**, perlu konfirmasi sebelum dibangun.

ID requirement: `<MODUL>-<NN>`. Modul: ROLE, AUTH, NAV, SM (Site Medic), AC (Alarm Center), DR (Dokter), MED (Medevac), SHIFT, MAP, MON (Monitor/perangkat), PJ, RPT, ADM, SLA, NOTIF, AUD, NFR.

---

## 1. Alur besar satu kasus

Enam tahap (`[WEB]`, selaras `[RT]` §Gambaran):

| # | Tahap | Pemilik | Status kasus (tampilan) | Selesai bila |
| --- | --- | --- | --- | --- |
| 1 | Assessment Masuk | Site Medic | Draft → New | Lapor Cepat / assessment dikirim, atau telepon dicatat AC |
| 2 | Alarm Center Review | Alarm Center | New → Need Review ⇄ Pending Information → Info Returned | PIC memutuskan: eskalasi dokter, atau selesaikan kasus ringan |
| 3 | Clinical Decision | Dokter Spesialis | Escalated | Keputusan dokter disahkan (SIGNED) |
| 4 | Evacuation Coordination | Alarm Center | Evacuation | Persetujuan pejabat + aset + RS + titik jemput dikonfirmasi |
| 5 | Hospital Handover | Alarm Center (Site Medic catat jemput) | Hospital Handover | Serah terima dengan nama penerima + bukti |
| 6 | Closed | Alarm Center | Resolved → Closed | CLOSE dengan alasan + keputusan tindak lanjut |

Cabang:
- Tahap 3 → "Observasi di site" → **In Progress** (Site Medic jalankan instruksi) → Resolved → Closed (tahap 4–5 dilewati).
- Tahap 3 → "Tidak perlu tindak lanjut" → Resolved.
- Tahap 2 → "Selesaikan tanpa dokter" (kasus ringan) → Resolved `[USULAN]` (`K`: SOP kasus yang boleh tanpa dokter).
- Closed → REOPEN (wajib alasan) → Need Review.
- Penanda (bukan status): **Critical/P1**, **SLA Breach**.

Prinsip global `[RT]`: berbasis kasus (kru sehat tidak tercatat); sistem tidak pernah memberi keputusan medis atau menyetujui medevac otomatis; setiap kejadian dicatat pelaku dan waktunya; waktu kejadian terpisah dari waktu input.

### 1.1 Pemetaan status tampilan → data — **DIGANTI (4 Des 2026)**

> Tabel di bawah tidak dipakai lagi. Sejak migrasi `010` status web disimpan langsung di `cases.operational_status` (`NEW` … `CLOSED`) + `cases.workflow`; "Info Returned" = `NEW` + `info_returned_at`; "Draft" = `submitted_at` NULL. Acuan: `TECHNICAL.md` §5 (kode) dan §6 (transisi). Disimpan untuk riwayat.

~~Status tampilan web diturunkan dari data, bukan kolom bebas.~~

| Status tampilan | Aturan turunan |
| --- | --- |
| Draft | `intake_reports` dari Site Medic belum dikirim (draft lokal/server) |
| New | kasus/laporan ada, `pic_user_id` NULL (= "Menunggu PIC"/"Laporan masuk" `[MK]`) |
| Need Review | ada PIC, belum ada `doctor_assignments` aktif, tidak ada permintaan info terbuka |
| Pending Information | ada `case_info_requests` status OPEN `[USULAN]` |
| Info Returned | `case_info_requests` ANSWERED, belum ditinjau PIC |
| Escalated | ada `doctor_assignments` aktif dan belum ada catatan keputusan dokter SIGNED |
| In Progress | keputusan dokter SIGNED = tangani di kapal; instruksi berjalan |
| Evacuation | `medevac_requests` aktif sebelum status Dijemput |
| Hospital Handover | `medevac_requests` status Dijemput / Tiba di RS |
| Resolved | `MARK_READY` (= "Siap ditutup" `[MK]`) |
| Closed | `CLOSE` |

---

## 2. ROLE — peran dan pilih konteks

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| ROLE-01 | Enam role: `SITE_MEDIC`, `ALARM_CENTER`, `DOCTOR`, `PJ_KLINIK`, `ADMIN`, `VIEWER`. Utama, cadangan, dan spesialis adalah satu role DOCTOR (dibedakan di `doctor_profiles`/`duty_shifts.duty_type` MAIN/BACKUP). | RT, TECH | S1 |
| ROLE-02 | Role aktif ditentukan oleh `user_role_scopes` (user_id, role_code, vessel_id NULL = semua kapal, starts_at, ends_at), bukan kolom di `users`. | RT | S1 |
| ROLE-03 | Layar **Roles / pilih konteks** (FR-01): pengguna dengan >1 cakupan wajib memilih role + kapal sebelum masuk; satu cakupan langsung masuk. | RT, WEB | S1 |
| ROLE-04 | Kartu role menampilkan: nomor tahap (01 Field intake, 02 Ops console, 03 Clinical decision), nama role, deskripsi, nama pengguna, jumlah pekerjaan menunggu, tombol Masuk / Lanjutkan. Role yang tidak dimiliki tampil redup dan tidak bisa dipilih. | WEB, USULAN | S1 |
| ROLE-05 | Strip "Alur satu kasus" 6 tahap + pemilik di layar Roles. | USULAN | S1 |
| ROLE-06 | Ganti konteks kapan saja dari menu Roles; menerbitkan access token baru (`POST /v1/auth/context`); tercatat di audit. | TECH | S1 |
| ROLE-07 | Role switcher bebas (tanpa akun) **hanya** di mode demo (`APP_DEMO_MODE=true`), termasuk tombol "Reset data". Produksi: hanya cakupan milik akun. | WEB, USULAN | S1 |
| ROLE-08 | Hak dan batas per role (matriks §2.1) dicek di backend di API, pencarian, peta, lampiran, laporan, ekspor. | RT | S1 |
| ROLE-09 | Dokter yang kasusnya dialihkan (REASSIGN) kehilangan akses tulis ke kasus itu. | RT | S1 |

### 2.1 Matriks role

| Role | Hak utama | Cakupan dan batas | Menu |
| --- | --- | --- | --- |
| Site Medic | Lapor Cepat, assessment, vital, tindakan, konfirmasi instruksi, catat dijemput | Kapal penugasan dan kasus aktif relevan | Site Medic (ponsel): Lapor Cepat, Assessment |
| Alarm Center | Terima telepon, ambil kasus, review, minta info, tugaskan/alihkan dokter, koordinasi medevac, serah terima RS, tutup kasus | Antrean kapal yang ditetapkan, info klinis seperlunya; **riwayat assessment lengkap boleh** (9 Des, `docs/specs/VITAL_RECORDING.md` K-3) | Antrean kasus, Peta armada, Serah terima shift, Dashboard SLA |
| Dokter | Terima/tolak konsultasi, catat dan sahkan keputusan, instruksi, rekomendasi medevac, addendum | Kasus penugasan + riwayat relevan | Konsultasi dokter (Escalated queue), Kelengkapan RME |
| PJ Klinik | Jadwal dan kewenangan klinis, kelengkapan RME, gabung identitas, setujui form template, tinjau SLA | Supervisi; pengesahan tetap atas nama penulis | Konsultasi dokter, Kelengkapan RME, Dashboard SLA, Master data |
| Admin Sistem | Akun, role, kapal, perangkat, konfigurasi, backup | **Tidak boleh membaca isi RME**; di perangkat hanya kode ukur, bukan nilai vital | Master data, Integrasi perangkat, Pengguna dan role, Jejak audit |
| Viewer Pertamina | Status kasus, progres medevac, rekap SLA | Tanpa identitas pasien dan isi klinis; peta nonaktif sampai disetujui (`K`) | Dashboard SLA |

---

## 3. AUTH dan NAV

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| AUTH-01 | Login username + password (argon2), rate limit 5/menit per username+IP → 429 `TOO_MANY_ATTEMPTS`. | TECH | S1 |
| AUTH-02 | Access JWT RS256 15 menit di memori; refresh opaque 7 hari / idle 12 jam di cookie httpOnly Secure SameSite=Strict Path=/v1/auth; rotasi per `family_id`; reuse → cabut family + audit. | TECH | S1 |
| AUTH-03 | Claim `role` hanya untuk menu FE; keputusan akses dari baris scope `ctx`. | TECH | S1 |
| AUTH-04 | `users.token_version` naik saat ganti password/nonaktif → semua sesi mati. | TECH | S1 |
| AUTH-05 | Logout mencabut family dan menghapus cookie; login/logout/gagal login tercatat di audit. | TECH | S1 |
| AUTH-06 | Interceptor FE: 401 → satu refresh single-flight → ulang request; gagal → login. | TECH | S1 |
| AUTH-07 | MFA. | TECH | S2+ |
| NAV-01 | Shell desktop: sidebar kiri grup EMERGENCY OPS (Roles, Patient Monitor), CLINICAL OPS (Site Medic, Alarm Center, Doctor), SYSTEM (Laporan, Administrasi); disaring per role dari `GET /v1/auth/me`. | WEB, RT | S1 |
| NAV-02 | Badge jumlah pekerjaan per menu (mis. Alarm Center = kasus perlu tindakan). | WEB | S1 |
| NAV-03 | Header: label tahap (OPS · …), judul layar, tanggal-jam zona pengguna, indikator "Sistem normal" (dari `/health`), avatar + nama + role + shift. | WEB, MK | S1 |
| NAV-04 | Footer: versi aplikasi; disclaimer "keputusan medis tetap tanggung jawab tenaga medis berwenang" di setiap layar. | WEB | S1 |
| NAV-05 | Site Medic mobile-first 360 px; layar lain desktop ≥1280 px dan tetap bisa dipakai di lebar sempit (menu menumpuk, tabel scroll). | TECH | S1 |
| NAV-06 | Setiap layar menangani state loading, kosong, error (toast dengan `request_id`), dan akses ditolak. | TECH | S1 |

---

## 4. SM — Site Medic (tahap 1)

### 4.1 Daftar kasus saya

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| SM-01 | Panel "My cases" berisi kasus kapal penugasan; filter: Semua, Editable (Draft, Pending Information), Pending (sedang diproses), Locked (Resolved, Closed); badge jumlah. | WEB | S1 |
| SM-02 | Tombol "+ Kasus baru" membuat draft dengan nomor kasus dari server saat dikirim. | WEB | S1 |
| SM-03 | Kartu kasus: prioritas, nomor kasus, nama pasien ("Untitled patient" bila kosong), klasifikasi, status, lokasi, indikator SLA. | WEB | S1 |

### 4.2 Lapor Cepat (layar 2)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| SM-10 | Field: Kondisi pasien (Gawat / Butuh dokter / Stabil), Jenis kejadian (Cedera / Sakit / Keracunan / Lainnya), Keluhan singkat, Pasien (opsional: nama atau nomor kru), Waktu kejadian, Nomor yang bisa dihubungi balik. | MK | S1 |
| SM-11 | Info "Kirim laporan singkat dulu; assessment dan vital bisa dilengkapi setelah kasus dibuka". | MK | S1 |
| SM-12 | Tampil "GPS kapal: posisi terakhir N menit lalu". | MK | S1 |
| SM-13 | Kirim dengan header `Idempotency-Key` dibuat di klien; kirim ulang dengan payload sama → respons sama; payload beda → 409 `DUPLICATE_REQUEST`. | RT, TECH | S1 |
| SM-14 | Tiga waktu disimpan: dilaporkan (`reported_at`), diterima sistem (`received_at`), diinput (`entered_at`). | RT | S1 |
| SM-15 | Offline: laporan disimpan di ponsel dan dikirim saat terhubung dengan kunci idempotensi yang sama. | RT | S2+ |

### 4.3 Assessment dan vital (layar 3, form lengkap web)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| SM-20 | Stepper 6 tahap kasus di atas form; tahap aktif disorot. | WEB | S1 |
| SM-21 | Metadata: Source (Site Medic), Created by, Created at, Classification. | WEB | S1 |
| SM-22 | Triase: Prioritas (P1/P2/P3, nilai dari `ref_codes`, `K`), Severity (Critical/High/Medium/Low), Klasifikasi (Trauma/Medis/Keracunan/Lainnya), tag (mis. Observasi). | WEB, USULAN | S1 |
| SM-23 | Pasien: pilih **kru terdaftar** (cari kru) atau **identitas sementara** (jenis kelamin, perkiraan usia, ciri). | MK | S1 |
| SM-24 | SAMPLE history: Nama karyawan, Nomor induk pekerja, Usia, Last meal, Allergies, Medications, Past medical history, Events / kronologi / mekanisme trauma. | WEB | S1 |
| SM-25 | Keluhan utama, hasil pemeriksaan, waktu pemeriksaan. | MK | S1 |
| SM-26 | Vital: TD, nadi, laju napas, SpO₂, suhu, GCS, skala nyeri; tiap nilai menampilkan sumber (Monitor/Manual) dan waktu ukur; nilai di luar ambang (ADM ambang vital) ditandai merah. | MK, WEB | S1 (manual) |
| SM-27 | Tambah vital manual: ukuran, nilai, waktu ukur → `observations.source_type = MANUAL`. | RT | S1 |
| SM-28 | Monitor Contec: tampil status monitor (online/idle), pembacaan terbaru; Site Medic **wajib centang "monitor terpasang pada <pasien>"** sebelum data disalin ke RME (`source_type = DEVICE`). Mode "Hybrid" = monitor + manual. | RT, MK, WEB | S2+ |
| SM-29 | Lokasi GPS: Nama lokasi/site, Jenis fasilitas (Offshore, Onshore, Drilling Rig, Production Facility, Support Vessel, Remote Camp), Sumber lokasi (GPS kapal, Mobile Phone GPS, Browser GPS, IP Location, Manual Input), Latitude, Longitude, Akurasi, Timestamp lokasi; tombol Ambil lokasi saat ini, Input manual, Refresh. Urutan sumber: GPS kapal → GPS ponsel/browser → IP → manual. Peta OSM + validasi: GEO-01..44 di `docs/specs/GPS_LOCATION.md`. | WEB, USULAN (GPS kapal didahulukan) | S1 |
| SM-30 | Situasi lapangan: Waktu kejadian, Kondisi lapangan, Tambahan kronologi, Risiko lingkungan, Akses evakuasi. | WEB | S1 |
| SM-31 | Lampiran: unggah foto, video, dokumen → `attachments` (object storage, klasifikasi, checksum, otorisasi sebelum unduh). | WEB, RT | S2+ |
| SM-32 | Medical work log: daftar kronologis aksi (waktu, isi, pelaku); kosong = "Belum ada work log". | WEB | S1 |
| SM-33 | Aksi: Simpan draft; Kirim ke Alarm Center (validasi isian wajib dari JSON Schema form); Telemedicine (nonaktif, "segera"). | WEB | S1 |
| SM-34 | Setelah dikirim, form terkunci untuk Site Medic kecuali: tambah vital, tambah work log, jawab permintaan info, konfirmasi instruksi. | WEB, USULAN | S1 |

### 4.4 Loop info, instruksi, jemput

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| SM-40 | Bila status Pending Information: banner kuning berisi pertanyaan Alarm Center + field jawaban + tombol "Kirim info ke Alarm Center" → Info Returned. | WEB, USULAN | S1 |
| SM-41 | Instruksi dokter: Site Medic hanya melihat versi sah terakhir; konfirmasi **diterima** dan **dilaksanakan** sebagai dua waktu terpisah; versi baru wajib dikonfirmasi ulang. | RT | S1 |
| SM-42 | RECORD_PICKUP (pasien dijemput) oleh Site Medic. | RT | S2+ |
| SM-43 | Serah terima shift Site Medic memakai tabel shift yang sama dengan cakupan satu kapal. | RT | S2+ |

---

## 5. AC — Alarm Center (tahap 2, 4, 5, 6)

### 5.1 Antrean dan catat telepon (layar 1)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| AC-01 | Case queue: judul + jumlah; kartu ringkas Need Review, Critical, Info Returned, SLA Breach (klik = filter). | WEB | S1 |
| AC-02 | Filter status: All, New, Need Review, Info Returned, Pending Information, Escalated, In Progress, Evacuation, Resolved, Closed, SLA Breach, Critical. | WEB | S1 |
| AC-03 | Urutan: Severity, Priority, SLA, Newest, Oldest. Default Severity lalu SLA. | WEB | S1 |
| AC-04 | Baris: prioritas/severity, nomor kasus, sisa/lewat SLA + bar, keluhan, status, kapal, PIC, dokter. Laporan belum tertaut kapal tampil "Laporan #L-xxxx · Kapal belum terkonfirmasi". | WEB, MK | S1 |
| AC-05 | Durasi dihitung dari waktu laporan diterima; tidak diulang saat ganti shift atau PIC. | MK | S1 |
| AC-06 | Polling `refetchInterval: 7000`; SSE dari outbox sebelum pilot. | TECH | S1 / S2+ |
| AC-07 | Empty state: "Pilih incident dari antrean untuk membuka Emergency Case workspace." | WEB | S1 |
| AC-08 | Catat telepon masuk: waktu input otomatis; Nomor penelepon; Kanal (Telepon/Radio/Telepon satelit); saran kapal dari nomor (+ peringatan bila nomor terdaftar di >1 kapal, pilih eksplisit); Kapal (atau Belum diketahui); centang "kapal sudah dikonfirmasi dengan pelapor"; Nama pelapor; Waktu kejadian dilaporkan; Ringkasan; kasus aktif di kapal itu → Tautkan ke kasus X / Buat kasus baru; Prioritas awal; tombol Simpan laporan, Simpan dan ambil kasus. | MK | S1 |
| AC-09 | Laporan ganda ditautkan manual oleh operator; dua korban = dua kasus ditautkan `related_case_id`. | RT | S1 |
| ACS-01 | **Alarm Center membuat kasus Site Medic sendiri**: tombol "+ New Emergency Case" di antrean. Hanya untuk akun yang juga memegang scope `SITE_MEDIC` yang aktif; tanpa itu tombol tidak tampil dan API membalas 403. Alasan: kasus emergensi tidak boleh tertahan karena harus ganti peran atau menunggu Site Medic. | USULAN (keputusan produk 8 Des) | S1 |
| ACS-02 | Pembuat (Alarm Center) mengisi **form Site Medic penuh** (patient, vital, geo, field situation, klasifikasi, lampiran) selama draft, sama seperti Site Medic. Saat dikirim, kasus **otomatis di-claim oleh pembuatnya**: langsung `ASSIGNED` (workflow Alarm Center Review), PIC = pembuat, tanpa berhenti di `NEW`. Operator lain tetap bisa `TAKEOVER` dengan alasan. | USULAN | S1 |
| ACS-03 | Kapal: default = kapal pada scope aktif; bila scope = semua kapal, wajib pilih. **Boleh diganti ke kapal mana pun dalam cakupan scope Alarm Center aktif** (tidak dibatasi scope Site Medic, agar laporan tidak tertahan). | USULAN | S1 |
| ACS-04 | Audit: `cases.source = 'ALARM_CENTER'`, `created_by` = pembuat; timeline dan audit mencatat `CREATE`/`SUBMIT_ASSESSMENT` oleh peran `ALARM_CENTER`. Hak ini **hanya untuk draf milik sendiri**: Alarm Center tetap tidak bisa mengedit bagian Site Medic pada kasus orang lain. Setelah dikirim, bagian Site Medic terkunci (kecuali Pending Information, sama seperti Site Medic). | USULAN | S1 |

### 5.2 Workspace kasus

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| AC-10 | Header: prioritas · severity, nomor kasus, status, nama pasien, NIP, usia, klasifikasi, lokasi, fasilitas, pembuat, SLA tahap ini. | WEB | S1 |
| AC-11 | Stepper 6 tahap. | WEB | S1 |
| AC-12 | Panel **Langkah berikutnya**: judul, petunjuk, tombol aksi sesuai status (tabel §5.3); tombol yang syaratnya belum terpenuhi nonaktif dengan alasan terbaca. | USULAN | S1 |
| AC-13 | Ringkasan: kronologi Site Medic, info tambahan (bila ada), vital terakhir dengan sumber + waktu, SAMPLE, dokter + keputusan, lokasi (snapshot saat laporan + posisi terkini). | WEB, MK | S1 |
| AC-14 | Empat status terpisah: operasional, dokter, medevac, catatan klinis. | MK | S1 |
| AC-15 | Linimasa/work log: waktu kejadian, isi, pelaku, `time_source` (SISTEM/DILAPORKAN/PERKIRAAN); append-only. | RT | S1 |
| AC-16 | Konflik CLAIM: 409 `CASE_ALREADY_CLAIMED` → banner merah, muat ulang antrean, tampilkan `request_id`. | TECH | S1 |

### 5.3 Aksi per status — **DIGANTI (4 Des 2026)**

> Diganti tabel aksi `HANDOFF_FRONTEND.md` §5 yang sudah dibangun di backend (`TECHNICAL.md` §6). `MARK_READY`, `RESUME`, `CHANGE_PRIORITY` dihapus; prioritas diubah lewat Save Review. `TAKEOVER`, `REOPEN`, `VERIFY_VESSEL` tetap ada di API, tidak di UI. Tabel lama di bawah hanya riwayat.

| Status | Aksi utama | Aksi lain | Aksi backend |
| --- | --- | --- | --- |
| New | Mulai review (ambil sebagai PIC) | Verifikasi kapal | `CLAIM`, `VERIFY_VESSEL` |
| Need Review | Eskalasi ke dokter (pilih dokter jaga, keputusan AC, catatan) | Minta info; Selesaikan tanpa dokter `[USULAN]`; Ubah prioritas (alasan) | `POST /doctor-assignments`, `REQUEST_INFO` `[USULAN]`, `CHANGE_PRIORITY` |
| Pending Information | (menunggu) | Hubungi kapal | — |
| Info Returned | Lanjutkan review | — | `REVIEW_INFO` `[USULAN]` |
| Escalated | (menunggu dokter) | Alihkan dokter (alasan + pengganti) | `REASSIGN` |
| In Progress | Tandai selesai | Eskalasi ulang | `MARK_READY` (`K`) |
| Evacuation | Koordinasi evakuasi (§7) | — | medevac actions |
| Hospital Handover | Catat serah terima | — | `HANDOVER` |
| Resolved | Tutup kasus (alasan + keputusan tindak lanjut) | — | `CLOSE` |
| Closed | Buka kembali (alasan) | — | `REOPEN` (`K`: siapa boleh) |
| semua | Ambil alih (alasan) | — | `TAKEOVER` (timer tidak diulang) |

Guard dari `[RT]`: CLAIM hanya bila belum ada PIC; MARK_READY hanya PIC, tidak ada medevac berjalan, konsultasi dokter selesai (sementara); CLOSE tidak dihalangi catatan klinis draft.

---

## 6. DR — Dokter (tahap 3)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| DR-01 | Escalated queue: jumlah; filter Perlu keputusan / Sudah diputuskan; empty "Pilih case dari antrian, atau tunggu eskalasi dari Alarm Center" + tombol ke Alarm Center. | WEB | S1 |
| DR-02 | Notifikasi saat ditugaskan (outbox). | RT | S1 (in-app) |
| DR-03 | Terima (`ACCEPT`) atau Tolak (`DECLINE`, alasan) konsultasi; satu dokter aktif per kasus (409 `ACTIVE_DOCTOR_EXISTS`). | RT, TECH | S1 |
| DR-04 | Detail kasus: header "Masuk sebagai <dokter> (utama/cadangan)", nomor kasus, prioritas, kapal, pasien + encounter, durasi berjalan; empat status; assessment Site Medic (diperiksa vs diinput); vital terakhir + sumber; posisi kapal (snapshot + terkini); riwayat; catatan Alarm Center. | MK | S1 |
| DR-05 | Form keputusan dari `form_templates` (JSON Schema, RJSF): Diagnosis kerja, Waktu keputusan, Keputusan tindak lanjut (Observasi di site / Rekomendasi evakuasi / Tidak perlu tindak lanjut), Alasan klinis medevac (wajib bila evakuasi), daftar Instruksi (+ tambah / hapus). | MK, WEB | S1 |
| DR-06 | Badge Draft dan "Belum lengkap: N isian"; Simpan draft; "Sahkan dan kirim" hanya bila `completeness = COMPLETE` (422 `NOTE_INCOMPLETE`). | RT, MK | S1 |
| DR-07 | Catatan SIGNED terkunci oleh trigger (422 `NOTE_LOCKED`); koreksi lewat addendum wajib `addendum_reason`; instruksi berubah lewat addendum → versi baru, versi lama tetap. | RT | S1 (API), UI addendum bila sempat |
| DR-08 | Dokter tidak bisa mencatat persetujuan medevac (403). | RT | S2+ |
| DR-09 | Setelah REASSIGN, akses tulis dokter lama hilang (403 `NOT_ASSIGNED`). | RT | S1 |
| DR-10 | Eskalasi otomatis ke cadangan bila tidak menerima dalam batas SOP. | RT | `K` |

---

## 7. MED — Evacuation Coordination dan Hospital Handover (tahap 4–5, layar 5)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| MED-01 | Tahapan medevac: Direkomendasikan → Menunggu persetujuan → Disetujui → Aset terkonfirmasi → Dijemput → Tiba di RS → Serah terima; cabang Tertunda, Ditolak, Dibatalkan `[USULAN]` (`K`). | MK, RT | S2+ |
| MED-02 | Keputusan pejabat dicatat Alarm Center: diputuskan oleh, kanal, keputusan (Disetujui/Tertunda/Ditolak), waktu keputusan; "sistem tidak menyetujui otomatis". | RT, MK | S2+ |
| MED-03 | Ditolak wajib alasan + instruksi tindak lanjut; Tertunda wajib alasan, PIC tindak lanjut, tenggat; jeda tidak dihitung terlambat SLA. | RT | S2+ |
| MED-04 | Titik jemput: peta + lat/lon, posisi kapal terkini; titik jemput tidak ikut bergeser; tombol Konfirmasi titik jemput. | MK | S2+ |
| MED-05 | RS tujuan dari master RS: tiap kontak dicatat per percobaan (waktu mulai-selesai, status Menerima/Menolak, alasan tolak wajib, nama penerima); hanya satu RS terpilih. | RT, MK | S2+ |
| MED-06 | Aset per leg dari master aset: tiap percobaan (status Tersedia/Tidak tersedia + alasan, Dikonfirmasi), ETA titik jemput, ETA tujuan, dispatcher; satu aset terpilih per leg; + tambah leg / leg tidak diperlukan. | RT, MK | S2+ |
| MED-07 | `CONFIRM_ASSET` hanya bila titik jemput dikonfirmasi, aset leg 1 dipilih, RS tujuan dipilih; checklist prasyarat terlihat. | RT, MK | S2+ |
| MED-08 | `RECORD_PICKUP` oleh Site Medic atau Alarm Center (laporan telepon); `RECORD_ARRIVAL`. | RT | S2+ |
| MED-09 | `HANDOVER` wajib nama penerima + bukti (lampiran). | RT | S2+ |
| MED-10 | Ringkasan rujukan (`RINGKASAN_RUJUKAN`) untuk RS; setiap buka/ekspor dicatat sebagai pengungkapan data. | RT | S2+, `K` |

---

## 8. SHIFT — Serah terima shift (layar 6)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| SHIFT-01 | Header: operator, akhir shift, nomor ST, waktu dibuat, status (Draft/Diserahkan/Diterima/Sebagian). | MK, RT | S2+ |
| SHIFT-02 | Sistem mengumpulkan kasus aktif dengan PIC operator: kasus, kapal, prioritas, timer berjalan, status, tindakan tertunda, catatan per kasus, status penerima. | RT, MK | S2+ |
| SHIFT-03 | Pilih penerima; dokter jaga shift berikutnya dari `duty_shifts` (utama + cadangan); catatan umum. | MK | S2+ |
| SHIFT-04 | Penerima konfirmasi per kasus; diterima → `TAKEOVER` atomik; ditolak tetap di PIC lama dengan alasan. | RT | S2+ |
| SHIFT-05 | Timer kasus tidak diulang; satu kasus hanya di satu serah terima terbuka. | RT | S2+ |
| SHIFT-06 | Operator pulang tanpa serah terima → TAKEOVER langsung dengan alasan. | RT | S1 (aksi) |

---

## 9. MAP dan MON — Peta armada, Patient Monitor, data perangkat

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| MAP-01 | Peta armada (MapLibre/Leaflet): posisi kapal sesuai hak akses, label kasus aktif + prioritas, titik jemput, posisi saat laporan; kontrol Jejak (mis. 6 jam terakhir), Tampilkan titik jemput, Snapshot posisi saat laporan. | MK | S2+ |
| MAP-02 | Daftar kapal: kesegaran data (Terbaru / Data Lama / Belum Ada Data, ambang di config), umur data, kasus terkait, catatan (mis. teknisi dihubungi). | MK | S2+ |
| MAP-03 | Posisi terbaru = `measured_at` terbesar; kiriman terlambat mengisi jejak tanpa menimpa posisi terbaru. | RT | S2+ |
| MAP-04 | Snapshot posisi saat laporan disimpan di `case_position_snapshots`. | RT | S1 (dari seed) |
| MAP-05 | Viewer tidak melihat peta sampai disetujui. | RT | `K` |
| MON-01 | Patient Monitor: kartu per kasus aktif berisi vital terbaru, status (Stabil / Perlu perhatian sesuai ambang), sumber. | WEB, USULAN | S2+ |
| MON-02 | Ingest: `ingest_events` → dedup `source_event_id` → cocokkan penempatan alat berdasarkan waktu ukur → Contec ke `monitor_readings` (staging), GPS ke `vessel_positions`. | RT | S2+ |
| MON-03 | Status ingest: DITERIMA, DUPLIKAT, GAGAL_VALIDASI, PERANGKAT_TIDAK_DIKENAL, DITINJAU, DIABAIKAN. | RT | S2+ |
| MON-04 | Data Contec masuk RME hanya setelah Site Medic mengonfirmasi pasien dan monitor. | RT | S2+ |
| MON-05 | Simulator HL7 + GPS (kiriman ganda, terlambat, alat salah kapal, putus koneksi). | RT | S2+ |
| MON-06 | Perekaman vital berdurasi (Dokter/Alarm Center), sesi monitor Site Medic, grafik vital, dan tab Riwayat assessment: VR-01..13, RA-01..06 di `docs/specs/VITAL_RECORDING.md`. Menggantikan placeholder "Grafik device = TODO" (§0.1) setelah dibangun. | USULAN (requirement 9 Des) | Belum dijadwalkan |
| MON-07 | Koneksi langsung Contec HL7 (MLLP): monitor push lewat internet + TLS ke satu port Ingest Gateway (stack terpisah, tanpa instalasi di kapal); device dikenali dari header pesan; IP publik di master device (bisa diubah Admin) untuk pengecekan dan cadangan identitas. Detail IG/IW/IS/IM di `docs/INGEST_GATEWAY.md` (menggantikan sebagian HL7-01..09 di `docs/specs/VITAL_RECORDING.md`). | Client (12 Des), ARCH (10 Des) | S2+ |

---

## 10. PJ — PJ Klinik (layar 10)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| PJ-01 | Antrean kelengkapan RME: filter (Kasus sudah ditutup operasional / Semua catatan draft); kolom Kasus/encounter, Catatan, Penulis, Kelengkapan (Lengkap / Kurang: <isian>), Umur draft (merah bila lama), tombol Ingatkan penulis. | MK | S2+ |
| PJ-02 | PJ Klinik memantau dan mengingatkan; pengesahan tetap atas nama penulis. | MK | S2+ |
| PJ-03 | Gabung identitas sementara → tetap: pilih manual (tidak pernah otomatis dari nama), alasan + dasar verifikasi; encounter, vital, catatan dipindah; identitas sementara ditandai "digabung ke"; audit. | RT, MK | S2+ |
| PJ-04 | Riwayat catatan per kasus: keputusan, addendum + alasan, versi instruksi (diterima/dilaksanakan). | MK | S2+ |
| PJ-05 | Kelola jadwal jaga dokter dan kewenangan klinis. | RT | S2+ |
| PJ-06 | Menyetujui `form_templates` (DRAFT → ACTIVE → RETIRED). | RT | S2+ |
| PJ-07 | Mengisi tinjauan keterlambatan SLA (penyebab, PIC koreksi, tenggat). | MK | S2+ |

---

## 11. RPT — Laporan dan Dashboard SLA (layar 7)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| RPT-01 | Filter: Periode, Kapal, Prioritas; Ekspor PDF, Excel, Print; **setiap ekspor tercatat di audit**. | MK, WEB | S2+ |
| RPT-02 | KPI: Total, New, Need Review, Pending Info, Escalated, Resolved, Closed, Critical P1, SLA Breach, Evakuasi, Kasus aktif, Menunggu PIC, Medevac berjalan + tahapnya, Tahap terlambat belum ditinjau; rata-rata waktu Response, Review, Clinical, Evac. | WEB, MK | S2+ |
| RPT-03 | Tabel Case Report: Case #, Patient, NIP, Location, Facility, Coordinates, Location Source, Classification, Priority, Severity, Status, Assigned Doctor, Alarm Decision, Hospital, Created, Resolved, Closed. | WEB | S2+ |
| RPT-04 | Tabel Evacuation Report: Case #, Type, Asset, From, Hospital, ETA, Status, Handover. | WEB | S2+ |
| RPT-05 | Tabel SLA per kasus: Case #, Priority, Response, Review, Escalation, Decision, Evacuation, SLA Status. | WEB | S2+ |
| RPT-06 | Capaian per tahap: Tahap, Target (per prioritas), Median, Tercapai, Terlambat, Tidak Terukur, Tidak Berlaku; label versi aturan SLA. | MK | S2+ |
| RPT-07 | Keterlambatan dan tindak lanjut: Kasus, Tahap, Lewat target, Penyebab, PIC koreksi, Tenggat (`sla_reviews`). | MK | S2+ |
| RPT-08 | Hospital Referral: Case #, Patient, Hospital, Contact, Referral Status, Handover Time. | WEB | S2+ |
| RPT-09 | Laporan = query terpisah per role (bukan kolom disembunyikan di UI). Viewer: tanpa identitas pasien dan isi klinis (kolom Patient/NIP tidak dikirim). | RT | S2+ |
| RPT-10 | Export `.xlsx` per laporan (semua baris sesuai filter + pencarian, maks 50.000), redaksi per role di backend, audit oleh backend. Detail RX di `docs/specs/DATA_EXPORT_IMPORT.md` §6. | USULAN | Sebelum go-live (P1.16) |

---

## 12. ADM — Administrasi (layar 8, 11, master)

| ID | Requirement | Sumber | Sprint |
| --- | --- | --- | --- |
| ADM-01 | Menu Admin: Master data, Integrasi perangkat (badge jumlah perlu ditinjau), Pengguna dan role, Jejak audit. | MK | S2+ |
| ADM-02 | Master data tab: Kapal dan kontak, Perangkat dan penempatan, Pengguna dan cakupan role, Jadwal dokter, RS rujukan, Aset evakuasi, Formulir klinis, Kode operasional, Aturan SLA dan GPS. | MK | S2+ (seed di S1) |
| ADM-03 | Kapal: kode (unik), nama, zona waktu, aktif; kontak resmi (dipakai saran kapal dari nomor). | RT ERD | S2+ |
| ADM-04 | Perangkat: vendor, model, tipe (GPS/MONITOR), external_id; penempatan ke kapal dengan `installed_at`/`removed_at` tidak tumpang tindih (exclusion constraint) dan `verified_at` setelah kiriman valid pertama dikonfirmasi Site Medic (BP-01). | RT | S2+ |
| ADM-05 | Pengguna dan role: buat/nonaktif akun, cakupan role per kapal dengan periode berlaku, reset password (naikkan token_version), daftar sesi aktif. | RT, WEB | S2+ |
| ADM-06 | Jadwal dokter (`duty_shifts`: dokter, mulai, selesai, MAIN/BACKUP) dan profil dokter (spesialisasi). | RT, WEB | S2+ |
| ADM-07 | RS rujukan: list Kode, Nama, Kota, Kemampuan, Helipad, Status + Tambah RS; form Kode, Nama, Jenis/kelas, Kota, Lat, Lon, Telepon IGD, Telepon utama, Email, Kemampuan (ICU, Trauma, Bedah ortopedi, Hiperbarik, Luka bakar, Helipad), Kontak resmi (+ tambah), Aktif (tampil sebagai tujuan medevac); "Terakhir diubah oleh · tanggal". | MK | S2+ |
| ADM-08 | Aset evakuasi: operator + kontak, aset (mode, registrasi, pangkalan, level medis BLS/ALS, kapasitas, jangkauan, kemampuan malam). Ketersediaan dicatat per kasus, bukan di master. | RT | S2+ |
| ADM-09 | Formulir klinis: template berversi JSON Schema, status DRAFT/ACTIVE/RETIRED, persetujuan PJ Klinik. | RT | S1 (satu template seed) |
| ADM-10 | Kode operasional (`ref_codes`): prioritas, severity, klasifikasi, jenis kejadian, kanal, kode alarm. | RT, WEB | S1 (seed) |
| ADM-11 | Aturan SLA (`sla_rules`: tahap, target per prioritas, event jeda/lanjut, versi) dan ambang GPS (Data Lama, Belum Ada Data) serta ambang vital parameter. | RT, WEB | S2+ |
| ADM-12 | Integrasi perangkat: kartu per kapal (GPS Terbaru/Data Lama, Monitor Online/Idle/Belum terdaftar); hitungan Tidak dikenal, Gagal validasi, Duplikat hari ini; tabel kiriman (Diterima, Sumber, ID perangkat, Status, Keterangan); detail alat tak dikenal (pertama, terakhir, schema, jumlah kiriman, kode ukur — **nilai disembunyikan untuk Admin**); tindakan pilih kapal + terpasang sejak → "Simpan dan proses ulang" N kiriman tertahan. | MK | S2+ |
| ADM-13 | API key integrasi (perangkat/gateway) dikelola Admin; disimpan hash. | WEB, USULAN | S2+ |
| ADM-14 | Jejak audit: filter pelaku, aksi, entitas, waktu, `request_id`; hanya baca. | RT, TECH | S1 (API) |
| ADM-15 | Konfigurasi dan backup: status backup terakhir dan uji restore (UAT 10). | RT | S2+ |
| ADM-17 | Export/import master data (`.xlsx`, Admin Sistem saja): export/import di masing-masing menu master, template unduhan aplikasi, import dua langkah (pratinjau → terapkan satu transaksi), upsert tanpa hapus, tanpa data kasus/RME/rahasia, audit; user baru pakai password default lalu wajib ganti sendiri. Detail EXP/IMP/IE di `docs/specs/DATA_EXPORT_IMPORT.md`. | USULAN | Sebelum go-live (P1.14) |
| ADM-16 | Admin tidak bisa membaca isi RME di semua endpoint (403). | RT | S1 |

---

## 13. Aturan lintas modul

### 13.1 SLA (P0.09)

| Kode | Mulai | Selesai | Tidak Berlaku bila |
| --- | --- | --- | --- |
| S1 | Laporan diterima sistem | Kasus diambil PIC | — |
| S2 | Kasus diambil PIC | Dokter pertama ditugaskan | Kasus tidak butuh dokter |
| S3 | Dokter ditugaskan | Ada dokter menerima | Tidak ada penugasan |
| S4 | Dokter menerima | Instruksi pertama disahkan | Tidak ada instruksi |
| S5 | Instruksi disahkan | Diterima Site Medic | Tidak ada instruksi |
| M1–M5 | Rekomendasi → keputusan → aset → dijemput → tiba → serah terima | — | Tidak ada medevac |
| R1 | Kasus ditutup | Semua catatan klinis disahkan | — |

- Dihitung ulang dari event (outbox → worker → `case_stage_metrics`); job berkala menandai tahap lewat target. Bukan timer manual.
- Status tahap: Tercapai, Terlambat, Berjalan, Tidak Berlaku, Tidak Terukur (waktu PERKIRAAN).
- Jeda (mis. medevac tertunda cuaca) dicatat terpisah. Target mengikuti prioritas saat tahap dimulai. Shift/PIC tidak memengaruhi.
- `[USULAN]` Pending Information **tidak** menghentikan S1–S2 (timer tetap jalan, sesuai teks layar).
- Target angka: `K`. UI menampilkan "Target SLA: menunggu SOP" sampai ada.

### 13.2 Notifikasi dan eskalasi

- Dokter diberi tahu saat ditugaskan (outbox). Bila tidak menerima dalam batas SOP → peringatan ke Alarm Center → alihkan ke cadangan (`K`; S1 = REASSIGN manual).
- `[USULAN]` Notifikasi ke Site Medic saat ada permintaan info dan instruksi versi baru; ke Alarm Center saat info masuk dan keputusan dokter disahkan.
- Kegagalan notifikasi dipantau sebagai metrik.

### 13.3 Transaksi dan data

- Setiap aksi: cek login + role + kapal → lock baris → validasi state machine → update → event → audit → outbox → commit.
- Error: 403 role/scope, 409 konflik, 422 transisi/field wajib/prasyarat. Katalog kode di `TECHNICAL.md` §2; tambah `INFO_REQUEST_OPEN` (409) dan `NO_OPEN_INFO_REQUEST` (422) bila `[USULAN]` disetujui.
- Tabel event append-only; `event_at` ≠ `entered_at`; `time_source`.
- Satu kasus = satu encounter; satu dokter aktif; satu RS terpilih per medevac; satu aset terpilih per leg; `intake_reports.idempotency_key` unik; `case_no` dari sequence.

### 13.4 Tabel (ERD 1–3 + tambahan)

| Kelompok | Tabel |
| --- | --- |
| Akses | users, roles, user_role_scopes, refresh_tokens, doctor_profiles, duty_shifts |
| Master | vessels, vessel_contacts, devices, device_assignments, ref_codes, form_templates, referral_facilities, referral_facility_contacts, asset_operators, asset_operator_contacts, transport_assets |
| Kasus | intake_reports, cases, case_events, case_position_snapshots, doctor_assignments, **case_info_requests** `[USULAN]` |
| Klinis | patients, patient_identifiers, encounters, observations, clinical_notes, clinical_instructions, instruction_acks |
| Perangkat | ingest_events, monitor_readings, vessel_positions |
| Medevac | medevac_requests, medevac_events, medevac_destinations, medevac_assets |
| SLA & shift | sla_rules, case_stage_metrics, sla_reviews, shift_handovers, shift_handover_items |
| Lintas | audit_events, outbox_events, attachments |

`[USULAN]` `case_info_requests`: id, case_id, requested_by, question, requested_at, answered_by, answer, answered_at, reviewed_by, reviewed_at, status (OPEN/ANSWERED/REVIEWED/CANCELLED). Kolom triase tambahan dari web pada kasus/intake: `severity_code`, `classification_code`, `facility_type`, `location_source`, `location_accuracy_m`, `location_measured_at`, `site_name`; field SAMPLE dan situasi lapangan masuk payload form assessment (JSONB), bukan kolom.

### 13.5 API (tambahan di luar `TECHNICAL.md` §7)

| Method & path | Role | Sprint |
| --- | --- | --- |
| `POST /cases/{id}/info-requests`, `POST /info-requests/{id}/answer`, `POST /info-requests/{id}/review` | AC / Site Medic / AC | S1 `[USULAN]` |
| `GET /cases?display_status=&sort=severity|priority|sla|newest|oldest` | AC, Dokter (scope) | S1 |
| `GET /doctor/queue` | Dokter | S1 |
| `POST /cases/{id}/medevac`, `POST /medevac/{id}/actions`, `POST /medevac/{id}/destinations`, `POST /medevac/{id}/assets` | AC (rekomendasi oleh Dokter) | S2+ |
| `GET/POST /shift-handovers`, `POST /shift-handovers/{id}/items/{item}/confirm` | AC, Site Medic | S2+ |
| `GET /fleet/positions`, `GET /vessels/{id}/track?hours=` | AC, PJ | S2+ |
| `GET /monitor/active` | AC, Dokter, Site Medic | S2+ |
| `GET /reports/sla`, `GET /reports/cases`, `GET /reports/evacuations`, `GET /reports/referrals`, `POST /reports/export` | per role | S2+ |
| `GET /rme/unsigned-notes`, `POST /patients/merge` | PJ Klinik | S2+ |
| CRUD `/admin/{vessels,devices,device-assignments,users,user-role-scopes,duty-shifts,referral-facilities,asset-operators,transport-assets,form-templates,ref-codes,sla-rules,api-keys}` | Admin (form-templates: approve PJ) | S2+ |
| `GET /admin/ingest-events?status=`, `POST /admin/ingest-events/reprocess` | Admin | S2+ |

### 13.6 Non-fungsional (P0.10)

- Produksi khusus Pertamina: DB, lampiran, backup, akses admin terpisah. Hanya data sintetis di dev/staging.
- Log JSON dengan `request_id`, tanpa data pasien/token/password.
- Backup + uji restore (UAT 10); retensi `K`.
- Pemantauan: usia GPS, kegagalan ingest, antrean notifikasi, kegagalan notifikasi.
- Lampiran di object storage dengan klasifikasi, checksum, otorisasi sebelum unduh.
- Aksesibilitas: elemen interaktif `<button>`/`<a>`, label form, fokus keyboard, kontras ≥4.5:1, target sentuh ≥44 px.

---

## 14. Keputusan terbuka (jangan dikarang)

| Pihak | Keputusan | Default sementara |
| --- | --- | --- |
| Tim operasi | Batas waktu respons dokter sebelum dialihkan | REASSIGN manual |
| Tim operasi | ~~Syarat MARK_READY / Resolved~~ | **Diputuskan 4 Des**: ikut web (Resolve oleh AC / Confirm Handover). MARK_READY dihapus |
| Tim operasi | Siapa boleh REOPEN | Alarm Center saja |
| Tim operasi | ~~Status Pending Information / Info Returned~~ | **Diputuskan 4 Des**: ikut web, tanpa flag dan tanpa tabel `case_info_requests` (status + `info_returned_at`) |
| Tim operasi | Boleh Alarm Center menyelesaikan kasus ringan tanpa dokter | **Aktif** (web: Resolve by Alarm Center). Perlu konfirmasi SOP |
| Tim operasi | **[baru]** Close Case wajib Closure Notes; hapus kasus hanya draft yang belum dikirim | Default HANDOFF §9, `TODO(SOP)` |
| Tim operasi + Pertamina | ~~Kode prioritas~~ | **Diputuskan 4 Des**: P1–P4 + severity Kritis/Observasi/Stabil (web). Merah/Kuning/Hijau dihapus |
| Tim operasi | Membuka kasus otomatis meng-claim (web) vs tombol eksplisit | **Ikut web** (HANDOFF §9): buka = `CLAIM`, 409 bila operator lain sudah ambil |
| Tim operasi + Pertamina | Pejabat berwenang aktivasi medevac + kanal sah | — |
| Tim operasi + Pertamina | Status DIBATALKAN medevac | Belum |
| Tim operasi + Pertamina | Target SLA per tahap/prioritas, aturan jeda | "menunggu SOP" |
| Tim operasi + Pertamina | Kanal cadangan saat gangguan | Telepon/radio dicatat AC |
| PJ Klinik | Isian wajib per formulir (termasuk SAMPLE), pengesahan, addendum | Satu template draft |
| PJ Klinik | Akses ringkasan rujukan | Belum |
| PJ Klinik | Cakupan interoperabilitas RME | Belum |
| Vendor | HL7 Contec, koneksi, ACK, ID dedup; protokol GPS, interval. Daftar rinci: `docs/INGEST_GATEWAY.md` §11 | Belum |
| Pertamina | Akses peta untuk Viewer; retensi data; target backup | Peta nonaktif Viewer |
| PIC proyek | Daftar 5 kapal, kontak resmi, pemetaan alat fisik | Placeholder |
| **[baru]** Produk | Telemedicine | Tombol nonaktif |
| **[baru]** Produk | Lokasi dari IP/browser untuk kapal (akurasi rendah) | Diizinkan, ditandai sumbernya |

## 15. Temuan dari klik langsung web referensi (3 Des 2026) — menggantikan asumsi di atas bila bertentangan

Satu kasus demo dijalankan penuh di browser: buka → minta info → Site Medic kirim ulang → eskalasi → keputusan dokter → evakuasi → serah terima → tutup.

### 15.1 Perilaku alur
| ID | Temuan | Dampak ke requirement |
| --- | --- | --- |
| WEB-01 | Membuka kasus New dari antrean langsung **meng-claim**: status New → **Assigned**, toast "Case di-claim (Assigned)", tercatat di audit (Claim Case, status New → Assigned). | Tambah status tampilan **Assigned** (= ada PIC, review belum diputuskan). Rekomendasi: tetap pakai tombol "Ambil kasus" eksplisit (CLAIM 409) agar membuka ≠ mengambil; usulkan ke tim operasi. |
| WEB-02 | Request More Information → status **Pending Information**, stepper kembali ke Assessment Masuk, form Site Medic jadi **Editable**; permintaan hanya terlihat sebagai entri work log. Site Medic klik "Submit to Alarm Center" → kembali ke antrean AC. | SM-40 tetap: tampilkan permintaan sebagai banner di atas form (perbaikan atas web). |
| WEB-03 | Escalate to Doctor wajib memilih Assigned Doctor dulu ("Pilih dokter di field Assigned Doctor sebelum Escalate"). Setelah eskalasi aplikasi pindah ke Doctor workspace; status Escalated. | Validasi 422 bila dokter kosong. |
| WEB-04 | Dokter "Submit to Alarm Center" → status **In Progress**, workflow Evacuation Coordination, evakuasi "Evakuasi Diminta" (bila ada rekomendasi evakuasi). | Sesuai §1.1. |
| WEB-05 | Confirm Hospital Handover → status evakuasi Serah Terima Selesai, kasus **Resolved**; Close Case (dengan Closure Notes) → **Closed**. Close Case nonaktif sebelum Resolved. | Sesuai §5.3. |
| WEB-06 | Final Report hanya bisa dibuat setelah Resolved/Closed. | Tambah RPT-10. |

### 15.2 Data dan field tambahan
| ID | Temuan |
| --- | --- |
| WEB-10 | Prioritas **P1–P4** (P1 Critical, P2 High, P3, P4); Severity **Stabil / Observasi / Kritis** (bukan Critical/High/Medium). |
| WEB-11 | Klasifikasi: Trauma, Cardiac, Respiratory, Heat Stroke, Chemical Exposure, Burn Injury, Occupational Injury, Other. |
| WEB-12 | Site Medic SAMPLE menambah **Company** (PT Pertamina Hulu Energi, PT Pertamina Drilling Services, PT Medco Energi, PT Chevron Pacific Indonesia, PT ExxonMobil Cepu Limited, Contractor / Subcontractor, Other); Allergies dan Medications berupa pilihan Ya/Tidak. |
| WEB-13 | Vital ringkas kasus: HR, BP, SpO₂, RR, Temp + **EKG 6 channel** (Ch1–Ch6). Live monitor Contec menampilkan HR, SpO₂, PR, RR, NIBP sys/mean/dia, T1, T2, TD, ST-1..3, PVC, ABP1/ABP2 sys/mean/dia, EtCO₂, waveform (ECG1–3, PLETH, RESP), daftar alarm (CRITICAL/WARNING/INFO, kode + teks, mis. "ECG Lead Off"); pilih bed; tombol **"Pull into case"** (mode Hybrid). |
| WEB-14 | Header Alarm Center punya **bar Live monitor**: jumlah klinik, bed, pasien, alarm, unread, 3 alarm teratas, waktu sinkron. |
| WEB-15 | Header kasus menampilkan **SLA per tahap**: Response, Review, Decision, Evac, Handover (sisa waktu / Breached N). Tombol aksi utama kontekstual di header ("Apply review decision", "Open Doctor workspace", "Coordinate evacuation", "Close case"). |
| WEB-16 | Tab workspace Alarm Center: Summary, Assessment, Alarm Center Review, Clinical Decision, Evacuation & Referral, Medical Work Log, Timeline, Audit Trail, Final Report, Executive View. |
| WEB-17 | Summary: Emergency Case Information (Case Number, Patient + NIP, Location + fasilitas, Priority, Severity, Classification, Status, Assigned Doctor, Created, Updated) dan Incident Metadata (Source, Channel, Location Source, Owner, Assigned Team, Current Status, Medical Workflow, Evacuation, Hospital). |
| WEB-18 | Form Alarm Center Review: Classification, Priority, Severity, Case Type, Assigned Doctor, Alarm Center Decision (Resolve by Alarm Center / Request More Information / Escalate to Specialist Doctor / Proceed to Evacuation Coordination), Review Notes, Escalation Reason, Notes for Doctor, Notes for Site Medic, Closure Notes; tombol Save Review, Resolve by Alarm Center, Request More Information, Escalate to Doctor, Proceed to Evacuation, Close Case. |
| WEB-19 | Doctor workspace: Escalated queue; tab Patient Summary, Assessment, Vital Sign & EKG, Telemedicine, Clinical Decision, Medical Work Log; panel Escalation context (Notes dari Alarm Center, Escalation Reason, Assigned Doctor, Alarm Decision, Priority, Severity). |
| WEB-20 | Form Clinical Decision: Clinical Notes, Remote Examination Summary, Diagnosis Utama, Diagnosis Banding, Risk Level (Low/Moderate/High), Emergency Classification (Immediate/Urgent/Delayed), Medication Instruction, Dose, Administration Method, Drug Safety Notes, Execution Instruction, Monitoring Instruction, Stabilization Instruction, Evacuation Recommendation, Hospital Referral Recommendation, Priority Notes; tombol Save Draft, Recommend Evacuation, Recommend Hospital Referral, Submit to Alarm Center. |
| WEB-21 | Evacuation Coordination: Evacuation Status (Belum Dimulai, Menunggu Keputusan Klinis, Evakuasi Diminta, Aset Ditugaskan, Dalam Perjalanan, Pasien Dijemput, Tiba di Rumah Sakit, Serah Terima Selesai), Evacuation Type (Ambulans, Helikopter, Marine Vessel), From, To, Hospital Destination, Hospital Contact, ETA, Evacuation PIC, Coordination Notes; tombol Request Ambulans/Helikopter/Marine Vessel, Update Evacuation Status, Confirm Hospital Handover; Peta lokasi pasien. **Catatan:** web tidak punya pencatatan persetujuan pejabat, percobaan RS/aset, atau prasyarat CONFIRM_ASSET — requirement MED-02..07 dari Rancangan Teknis tetap berlaku. |
| WEB-22 | Medical Work Log: kolom Timestamp, User, Role, Type, Notes; tipe: Assessment Update, Alarm Center Review, Escalation, Clinical Decision, Evacuation Coordination, Hospital Handover, Closure; tombol Add Work Log. |
| WEB-23 | Timeline: entri waktu · pelaku · deskripsi (mis. "Alarm Center membuka case (New → Assigned)"). Audit Trail: Timestamp, User, Role, Action, Field, Previous, New, IP, Device. |
| WEB-24 | Final Report (Generate, Download PDF, Print): 1 Executive Summary, 2 Case Information, 3 Patient, 4 Medical Assessment, 5 Vital Sign, 6 GPS & Field Situation, 7 Alarm Center Review, 8 Clinical Decision, 9 Medication Instruction, 10 Execution Instruction, 11 Evacuation Summary, 12 Hospital Referral, dst. |
| WEB-25 | Executive View: Kasus hari ini, Kasus kritis, Evakuasi berjalan, Telemedicine aktif, rata-rata Response, Review AC, Keputusan klinis, Waktu evakuasi, Serah terima RS; chart by Facility, Classification, Severity, Priority, Evacuation Type, Monthly Trend, Hospital Referral, SLA Compliance. |
| WEB-26 | Patient Monitor dashboard: KPI Clinics, Beds, Patients, Live Vitals, Waveforms, Active Alarms, Unread Alerts, HL7 Logs; Bed board dengan pencarian + filter All/Occupied/Alarm; Live bedside per bed; Vital signs. |

### 15.3 Catatan risiko (web tetap acuan; perlu konfirmasi bila ingin diubah)
- Web tidak meminta alasan untuk ubah prioritas atau reopen, tidak mencegah dua operator meng-claim kasus yang sama, dan Site Medic bisa **Delete** kasus. Prototipe mengikuti web; aturan Rancangan Teknis (alasan wajib, 409, append-only) baru diterapkan bila disetujui.
- Satu tambahan kecil di prototipe: permintaan info Alarm Center juga tampil sebagai banner di form Site Medic (di web hanya di work log).
- Web memakai GPS browser/IP; GPS kapal belum ada di web.

## 16. Tidak diketahui dari sumber

- Isi UAT 01–10 selain UAT 06 (medevac destinations/aset) dan UAT 10 (backup + restore) tidak ada di dokumen project.
- Isi BP-xx selain BP-01, BP-02, BP-12, BP-16 tidak ada di dokumen project.
- Halaman Admin web sebagian besar kosong; requirement ADM diambil dari Rancangan Teknis dan mockup. Patient Monitor web sudah dilihat langsung (WEB-13, WEB-26).
- Halaman Reports web belum diklik langsung; isi RPT dari pembacaan teks halaman.
