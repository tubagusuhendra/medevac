# Spec: Alur laporan → kasus dibuka → dokter (Lapor Cepat, kasus, snapshot posisi, penugasan, kirim ke dokter)

Status: **rev. 4, disetujui dengan koreksi (lihat §0.1)** · Tiket: P0.02 (lanjutan D5/D6) + D7b · Branch: `feat/d8-case-open-flow`

Sumber: `docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md` (langkah 1–4 alur kerja, state machine penugasan, ERD 2),
`docs/schema/alur-kerja-kasus.png`, `docs/schema/sm-penugasan-dokter.png`, dan mockup
`LaporCepat.html` (membuat kasus), `Assessment.html` (kirim ke dokter), `Main.html` (antrean + catat telepon), `DetailKasus.html`.

Perubahan dari rev. 1: jawaban Anda "ikuti saran" untuk 5 pertanyaan sudah dimasukkan (§11); dua mockup baru
menambah **layar Site Medic** (ponsel) sehingga cakupan dipecah menjadi 3 modul (§0) agar bisa dikirim dan diuji bertahap.

## 0.1 Koreksi dari review (rev. 3/4, mengalahkan teks lain di dokumen ini)

Sumber kebenaran: `Rancangan_Teknis_MEDSA_Kapal_Pertamina.md` dan mockup `docs/mockup-medsa/*.html`.

1. **Tampilan mengikuti ukuran layar, bukan peran.** Mockup ponsel (`LaporCepat.html`, `Assessment.html`) hanya acuan susunan layar ponsel. Di ponsel layar tampil sebagai mockup (`MobileLayout`: bilah judul gelap, isi bergulir, bilah aksi di bawah); di browser desktop layar yang sama tampil sebagai halaman biasa di dalam `DesktopLayout` (menu samping tetap ada). Dipilih lewat `ResponsiveLayout` + `useIsPhone` (`max-width: 767px`). Aturan 14a CLAUDE.md. (Rev. 3 dan 4 sempat salah: rev. 3 membuat semua browser memakai tampilan browser, rev. 4 membuat Site Medic selalu memakai tampilan ponsel.)
2. **Dokter diisi dan ditugaskan oleh Alarm Center**: kolom Dokter di antrean `Main.html`, kartu Dokter di panel kasus.
3. **Jenis kejadian = kotak centang (boleh lebih dari satu)** seperti `LaporCepat.html`. Kolom `incident_type` (satu nilai) diganti `incident_types` (larik) lewat migrasi `006`. Kode: `INJURY`, `ILLNESS`, `POISONING`, `OTHER`.
4. **Alarm Center yang membuka kasus** (`POST /cases` tetap hanya Alarm Center).
5. **Offline di ponsel ditunda**: Rancangan Teknis menaruh "rekonsiliasi offline" di Tahap 2 (P0.08). Sekarang: gagal kirim → pesan "belum terkirim, coba lagi" dengan kunci idempotensi dipertahankan.
6. Peta kemampuan §0 dipakai apa adanya. Tanpa pengurutan khusus untuk "Gawat": `Main.html` tidak memilikinya; kondisi hanya ditampilkan.
7. Posisi manual memakai `POST /cases/{id}/position` (bukan `PUT`): tabel snapshot append-only.

## 0. Peta kemampuan

Satu permintaan kini mencakup tiga kemampuan yang bisa dikirim dan diuji sendiri-sendiri, jadi dipecah:

| Modul | Tanggung jawab | Bergantung pada | Mockup |
| --- | --- | --- | --- |
| `case-open` | Laporan jadi kasus: konfirmasi kapal, buat/tautkan, PIC, **snapshot posisi** | (sudah ada D5/D6) | `Main.html`, `LaporCepat.html` (sisi penerima) |
| `lapor-cepat` | **Layar Site Medic (tampilan ponsel)** untuk membuat laporan → membuat kasus | `case-open` | `LaporCepat.html` |
| `doctor-handoff` | **Menugaskan dokter**, respons dokter, REASSIGN; **assessment Site Medic + vital → "Kirim ke dokter"**; layar dokter | `case-open`, `lapor-cepat` | `Assessment.html`, `DetailKasus.html`, `sm-penugasan-dokter.png` |

Urutan: `case-open` → `lapor-cepat` → `doctor-handoff`. Tiap modul diuji dan di-commit sebelum yang berikut.
Spec ini merinci `case-open` dan `lapor-cepat` penuh; `doctor-handoff` dirinci di §7 dan dipecah lagi (penugasan dulu, assessment kemudian) agar tiap irisan ≤ ~5 file.

## 1. Objective

Alur dokumen: **laporan masuk → kasus dibuka → konsultasi dokter**:

> Site Medic mengirim Lapor Cepat atau menelepon Alarm Center. Alarm Center memastikan kapal, membuat kasus baru atau menautkan ke kasus aktif, lalu satu operator menjadi PIC.
> **Posisi GPS saat itu disimpan.** Site Medic mendaftarkan pasien dan vital (assessment) lalu **mengirim ke dokter**. Alarm Center **menugaskan dokter jaga**; bila tidak merespons, dialihkan ke cadangan.

Yang sudah ada: `VERIFY_VESSEL`, kasus baru, tautkan laporan, `CLAIM`, antrean + panel detail, catat telepon (Alarm Center), `POST /intake-reports` dengan `QUICK_REPORT` (API-nya sudah ada, **UI Site Medic belum**).

Yang **belum ada** dan dibangun:

| # | Kemampuan | Pengguna | Modul |
| --- | --- | --- | --- |
| A | **Snapshot posisi** saat kasus dibuka / kapal dikonfirmasi | Sistem | `case-open` |
| B | **Layar Lapor Cepat** (tampilan ponsel): kondisi, jenis kejadian, keluhan, pasien (opsional), waktu kejadian, nomor balik → kirim | Site Medic | `lapor-cepat` |
| C | **Antrean laporan Lapor Cepat** di Alarm Center menjadi kasus (sudah ada sebagian) + penanda kondisi Gawat | Alarm Center | `case-open` |
| D | **Penugasan dokter** dari panel kasus + kolom Dokter di antrean | Alarm Center | `doctor-handoff` |
| E | **Respons dokter** terima/tolak/mulai/selesai + layar "Kasus saya" | Dokter | `doctor-handoff` |
| F | **REASSIGN** dengan alasan + pengganti, satu transaksi | Alarm Center | `doctor-handoff` |
| G | **Assessment Site Medic**: pasien (terdaftar/sementara), keluhan, pemeriksaan, vital manual, **Kirim ke dokter** | Site Medic | `doctor-handoff` |

Bukan tujuan: form keputusan/instruksi dokter (D8), medevac, peta armada penuh, integrasi alat GPS/Contec nyata, notifikasi push, antrean offline di ponsel (lihat Open Questions).
Sistem tidak memilih atau menyetujui apa pun secara medis; hanya mencatat siapa, kapan, apa.

## 2. Asumsi

1. **Sumber posisi GPS belum ada** (`vessel_positions` dan `ingest_events` belum dibuat; menunggu P0.06). Snapshot memakai posisi terbaru kapal bila ada; bila tidak, kasus **tetap dibuka** dan snapshot ditandai "posisi belum tersedia". Alarm Center boleh mengisi posisi manual (`source_type='MANUAL'`). Tabel `vessel_positions` tidak dibuat di sini; hanya antarmuka `latest_position(vessel_id)`. Mockup `LaporCepat.html` menulis "GPS kapal: posisi terakhir 3 menit lalu": di Tahap 1 teks itu menjadi "Posisi kapal belum tersedia" bila tidak ada data (jujur, bukan angka palsu).
2. **Dokter jaga** = `duty_shifts` yang mencakup waktu sekarang dan cakupan kapal cocok; urut `MAIN` lalu `BACKUP`. Sistem **menyarankan** (dokter MAIN terpilih di dropdown), Alarm Center yang memilih.
3. Satu dokter aktif per kasus (constraint DB `uq_doctor_assignments_active` sudah ada) → 409 `ACTIVE_DOCTOR_EXISTS`.
4. **Menugaskan hanya bila kasus sudah ber-PIC** dan belum `READY_TO_CLOSE`/`CLOSED` (jawaban #3).
5. **Tidak ada eskalasi otomatis** saat dokter diam (SOP belum diputuskan, TECHNICAL §11); REASSIGN manual. `# TODO(SOP)`.
6. **`DECLINE`**: hanya dokter ybs, alasan wajib; kasus kembali menunggu penugasan, **tidak** otomatis ke cadangan (jawaban #4).
7. Akses dokter ke kasus lewat penugasan (`case_access`, TECHNICAL §3): hanya kasus yang pernah ditugaskan; kehilangan akses tulis setelah dialihkan.
8. **Site Medic membuat kasus lewat Alarm Center**: Lapor Cepat membuat `intake_reports` (`QUICK_REPORT`); kasus dibuka Alarm Center (sesuai alur dokumen "Alarm Center ... membuat kasus"). Site Medic **tidak** memanggil `POST /cases` (hanya Alarm Center, sudah ada test otorisasi).
9. **Pasien opsional di Lapor Cepat** ("Pasien (bila sudah tahu)"): disimpan sebagai `patient_hint` (kolom sudah ada). Pendaftaran pasien resmi di Assessment (modul `doctor-handoff`).
10. **Jenis kejadian** di mockup berupa kotak centang (boleh >1), sedangkan `intake_reports.incident_type` hanya satu nilai → lihat Open Question 6.
11. Perubahan skema dihindari; bila perlu → migrasi `006` baru (bukan edit 001–005).
12. **Bug durasi** (kasus ditutup tetap berjalan): **sudah diperbaiki** di commit `fix(cases): stop the queue duration when a case is closed`.

## 3. Commands

```bash
make migrate && make seed && make up            # backend :8000 (Postgres lokal)
cd medevac-frontend && npm run dev              # frontend :5173
cd medevac-backend && uv run pytest && uv run ruff check . && uv run ruff format --check . && uv run mypy app tests migrations seed.py
cd medevac-frontend && npm run lint && npm run test && npm run build
make gen-client                                 # setelah schema API berubah; commit hasilnya
```

## 4. Struktur

```
medevac-backend/app/
  domain/state_machines.py        + transisi penugasan dokter
  models/cases.py                 + DoctorAssignment (lengkap), CasePositionSnapshot
  repositories/positions.py       (baru) snapshot + latest_position() (antarmuka P0.06)
  repositories/assignments.py     (baru) dokter jaga, penugasan aktif, filter cakupan
  services/assignment_service.py  (baru) satu transaksi
  services/case_service.py        snapshot di create_case / VERIFY_VESSEL
  api/v1/assignments.py           (baru)
medevac-frontend/src/
  layouts/MobileLayout.tsx        (baru) header gelap + isi + bilah aksi bawah (layar ponsel)
  layouts/ResponsiveLayout.tsx    (baru) memilih bingkai menurut lebar layar
  features/quick-report/          (baru) QuickReportPage.tsx, api.ts
  features/assessment/            (baru, modul doctor-handoff) AssessmentPage.tsx
  features/cases/                 CaseDetail (+Posisi, +Dokter), AssignDoctor.tsx, QueueTable (+kolom Dokter)
  features/doctor/                (baru) MyCasesPage.tsx
```

## 5. Kontrak API (prefix `/v1`) per modul

**`case-open`**

| Method & path | Role | Catatan |
| --- | --- | --- |
| `POST /cases/{id}/position` `{lat, lon, measured_at?}` | Alarm Center | Posisi manual (`MANUAL`), menambah baris snapshot (append-only) |
| `GET /cases/{id}` | (ada) | `CaseOut` + `position` (snapshot terakhir: lat, lon, `measured_at`, `source_type`) atau `null` |
| `POST /cases`, `POST /cases/{id}/actions` | (ada) | Menulis snapshot bila posisi tersedia; tidak pernah gagal karena posisi |

**`lapor-cepat`**: memakai `POST /intake-reports` yang sudah ada (`channel=QUICK_REPORT`, header `Idempotency-Key` wajib, `condition`, `incident_type`, `complaint`, `patient_hint`, `incident_at`, `callback_phone`). Tidak ada endpoint baru; `GET /vessels` dan `/ref-codes` dipakai ulang. Site Medic otomatis memakai kapal penugasannya (sudah diterapkan service).

**`doctor-handoff`** (dirinci saat modul itu dimulai; ringkas):

| Method & path | Role |
| --- | --- |
| `GET /doctors/on-duty?vessel_id=` | Alarm Center |
| `POST /cases/{id}/doctor-assignments`, `GET /cases/{id}/doctor-assignments` | Alarm Center / dokter terkait |
| `POST /doctor-assignments/{id}/actions` (`ACCEPT`/`DECLINE`/`START_CONSULT`/`COMPLETE` oleh dokter; `REASSIGN` oleh Alarm Center) | sesuai aksi |
| `GET /doctors/me/cases` | Dokter |
| `POST /cases/{id}/patient`, `POST /encounters/{id}/observations`, `POST /cases/{id}/send-to-doctor` | Site Medic |

Semua membalas `ApiResponse`, punya `response_model`, contoh OpenAPI, dan test otorisasi (aturan 16–19 CLAUDE.md).
Kode error baru: `DOCTOR_NOT_ON_DUTY` (422), `CASE_NOT_ASSIGNABLE` (422); `ACTIVE_DOCTOR_EXISTS` (409) dan `NOT_ASSIGNED` (403) sudah ada di katalog.

State machine penugasan (`sm-penugasan-dokter.png`): `ASSIGN`→`ASSIGNED`; `ACCEPT`→`ACCEPTED`; `DECLINE`→`REJECTED` (alasan);
`START_CONSULT`→`IN_CONSULTATION`; `COMPLETE`→`COMPLETED`; `REASSIGN` dari `ASSIGNED`/`ACCEPTED`/`IN_CONSULTATION` → `REASSIGNED` + baris baru `ASSIGNED` dalam satu transaksi (alasan + pengganti wajib).
Tiap aksi: lock `FOR UPDATE` → validasi → update → `case_events` (`event_at` terpisah dari `entered_at`) → audit → outbox → commit.

## 6. Layar Lapor Cepat (`lapor-cepat`, dari `LaporCepat.html`)

Tampilan ponsel (koreksi 1), `MobileLayout`, satu kolom penuh lebar, tombol "Kirim ke Alarm Center" menempel di bawah layar. Di layar lebar (browser desktop) kolom dipusatkan dengan lebar maksimum ±480 px agar tetap terbaca:

- Header: "Lapor Cepat", `VSL-003, [Nama kapal], Hendra (Site Medic)` dan tombol kembali.
- Banner: "Kirim laporan singkat dulu. Assessment dan vital bisa dilengkapi setelah kasus dibuka."
- **Kondisi pasien**: pilihan tunggal **Gawat / Butuh dokter / Stabil** (`CRITICAL`/`NEEDS_DOCTOR`/`STABLE`), tanpa nilai awal; tidak boleh kosong (laporan tanpa kondisi tidak dikirim).
- **Jenis kejadian**: kotak centang Cedera / Sakit / Keracunan / Lainnya (`incident_types`, boleh lebih dari satu; migrasi `006`).
- **Keluhan singkat** (wajib, maks 2000), **Pasien (bila sudah tahu)** (opsional, `patient_hint`), **Waktu kejadian** (default sekarang, `incident_at`, tidak boleh di masa depan), **Nomor yang bisa dihubungi balik** (`callback_phone`).
- Catatan di bawah waktu: "Waktu kirim dicatat terpisah." (`received_at` dari server; `reported_at` = waktu kejadian dilaporkan).
- Tombol **"Kirim ke Alarm Center"**; sukses → layar konfirmasi "Laporan terkirim" + tombol "Buat laporan baru".
- Kunci idempotensi satu per isian (pola yang sama dengan `CallForm`): kirim ulang setelah gagal tidak menggandakan laporan.
- Teks posisi: "Posisi kapal: …" hanya bila ada data; jika tidak "Posisi kapal belum tersedia" (lihat asumsi 1).
- A11y: tombol radio berkelompok dengan `fieldset`/`legend`, target sentuh ≥ 44 px, label terlihat, error di samping kolom, `aria-live` untuk status kirim. Diuji di 320, 430, 768, 1440 px.
- Navigasi `SITE_MEDIC` tanpa menu samping: halaman awal = Lapor Cepat; tombol kembali di header. "Kasus aktif" (daftar kasus kapalnya, jalan masuk ke Assessment) menyusul di modul `doctor-handoff`.

## 7. Layar Assessment & "Kirim ke dokter" (`doctor-handoff`, dari `Assessment.html`)

Dirinci di rev. berikut saat modul dimulai; ringkas agar cakupan terlihat:
Header `MDS-… · Assessment`, `Encounter … · Catatan berstatus Draft`; kartu **Pasien** (Kru terdaftar / Identitas sementara + cari kru), **Keluhan dan pemeriksaan** (keluhan utama, hasil pemeriksaan, waktu pemeriksaan), **Tanda vital** (manual saja di Tahap 1; baris Contec dari mockup hanya muncul bila ada pembacaan, yaitu nanti P0.05; kotak "konfirmasi monitor terpasang pada pasien" juga menunggu P0.05; tambah vital manual: ukuran dari `ref_codes MEASURE`, nilai, waktu ukur), tombol **Simpan draft** dan **Kirim ke dokter**.
"Kirim ke dokter" = menandai kasus siap konsultasi dan memberi tahu Alarm Center (outbox) untuk menugaskan dokter; **tidak** memilih dokter dan **tidak** memberi keputusan medis.
Satu kasus = satu pasien/encounter (constraint DB). Vital disimpan dengan `source_type=MANUAL`, `measured_at` (event) terpisah dari `entered_at`.

## 8. Gaya kode

Ikuti pola D5/D6: `XxxIn`/`XxxOut`, service memegang transaksi dan `commit()`, router tanpa logika bisnis, `AppError` UPPER_SNAKE, label UI bahasa Indonesia, kode status bahasa Inggris. Frontend: hook TanStack Query di `api.ts`, `unwrap()`, `ErrorNotice` dengan `request_id`, token warna dari `index.css`, React Hook Form + zod, a11y sesuai skill. Komponen ≤ ~200 baris.

## 9. Strategi pengujian

| Level | Isi |
| --- | --- |
| Unit | Tabel transisi penugasan; validasi zod form Lapor Cepat |
| Integrasi (Postgres) | Snapshot tertulis saat kasus dibuka; kasus tetap terbuka bila posisi tidak ada; tugaskan dua kali → 409; **dua Alarm Center menugaskan paralel** → satu sukses; REASSIGN atomik; kirim ulang Lapor Cepat dengan kunci sama → satu laporan |
| Otorisasi | Matriks role × endpoint; Site Medic hanya kapalnya; dokter setelah REASSIGN kehilangan akses tulis; Admin/Viewer ditolak |
| Waktu | `event_at` terpisah dari `entered_at`; waktu kejadian masa depan ditolak |
| Frontend | Form Lapor Cepat (validasi, kirim, gagal-lalu-ulang), panel Posisi / "belum tersedia", penugasan, kolom Dokter, layar dokter |
| Browser nyata | axe 0 pelanggaran; 320/430/768/1440 px; alur penuh `medic3` → `alarm1` → `dokter.utama` |

## 10. Batasan

- **Selalu:** lock + state machine + event + audit + outbox dalam satu transaksi; filter cakupan di repository; test otorisasi per endpoint; commit kecil per irisan; `make gen-client` setelah API berubah; hanya data sintetis.
- **Tanya dulu:** migrasi skema (mis. `vessel_positions`, kolom jenis kejadian ganda); dependency baru; ubah CI.
- **Jangan:** memilih/menyetujui dokter otomatis; eskalasi otomatis tanpa SOP; menulis isi klinis atau identitas pasien ke log/audit/outbox; membuat data GPS palsu di kode produksi.

## 11. Jawaban yang sudah dimasukkan ("ikuti saran")

1. Sumber posisi: snapshot manual + "belum tersedia" sampai P0.06; `vessel_positions` ditunda.
2. Dokter MAIN tersaran dan terpilih di dropdown, tetap bisa diganti.
3. Menugaskan butuh PIC dulu.
4. `DECLINE`: kasus kembali menunggu penugasan, bukan otomatis ke cadangan.
5. Layar dokter "Kasus saya" masuk (irisan terakhir `doctor-handoff`), tanpa form keputusan (D8).

## 12. Urutan kerja (irisan vertikal; tiap irisan diuji, lalu di-commit)

1. **`case-open`**: snapshot posisi (model, repo, dipanggil di `create_case`/`VERIFY_VESSEL`, `PUT /cases/{id}/position`, kartu "Posisi" di panel).
2. **`lapor-cepat`**: `ResponsiveLayout` + `QuickReportPage` (rute `/quick-report`) + test (+ migrasi `006` jenis kejadian ganda).
3. **`doctor-handoff` a**: state machine + `assignment_service` + `POST /cases/{id}/doctor-assignments` + `GET /doctors/on-duty`.
4. **`doctor-handoff` b**: aksi dokter + REASSIGN + akses dokter ke kasus.
5. **`doctor-handoff` c**: kartu Dokter di panel + kolom Dokter di antrean.
6. **`doctor-handoff` d**: Assessment Site Medic (pasien, keluhan, vital manual, Kirim ke dokter).
7. **`doctor-handoff` e**: layar dokter "Kasus saya".

## 13. Kriteria sukses

- Site Medic dapat mengirim Lapor Cepat dari ponsel (≥ 320 px) dan layar lebar (kolom dipusatkan) dan laporan muncul di antrean Alarm Center; kirim ulang tidak menggandakan.
- Membuka kasus menyimpan snapshot posisi atau menandainya belum tersedia, tanpa memblokir.
- Alarm Center dapat menugaskan dokter jaga; dua penugasan aktif pada satu kasus mustahil (diuji di DB); `REASSIGN` satu transaksi dengan alasan + pengganti; riwayat tetap.
- Dokter hanya melihat dan menindak kasus penugasannya; kehilangan akses tulis setelah dialihkan.
- Site Medic dapat mengisi assessment + vital manual dan "Kirim ke dokter" tanpa memilih dokter.
- Durasi antrean berhenti saat kasus ditutup (sudah).
- `ruff`, `mypy`, `pytest`, `npm run lint`, `npm run test`, `npm run build` hijau; axe 0 pelanggaran; tidak ada data pasien di log/audit/outbox.

## 14. Pertanyaan terbuka

Tidak ada yang menahan pekerjaan. Dicatat untuk nanti: kode prioritas Merah/Kuning/Hijau masih placeholder SOP; batas waktu respons dokter belum diputuskan (REASSIGN manual); sumber posisi nyata menunggu P0.06.

## 15. Addendum: Lapor Cepat CRUD dan masuk antrean (alur kerja langkah 1–2)

Sumber: Rancangan Teknis, "Alur kerja satu kasus" langkah 1–2 dan "Gangguan dan rekonsiliasi" ("laporan ganda ditautkan manual oleh operator").

| Aksi | Siapa | Aturan |
| --- | --- | --- |
| Create | Site Medic, Alarm Center | Sudah ada (`POST /intake-reports`, `Idempotency-Key`) |
| Read | Pelapor: `GET /intake-reports/mine`, `GET /intake-reports/{id}`. Alarm Center: antrean + panel kanan | Site Medic hanya laporannya sendiri; Alarm Center sesuai cakupan kapal |
| Update | Pelapor | `PUT /intake-reports/{id}`. Hanya selama belum bertaut ke kasus dan belum dibatalkan. `reported_at`, `received_at`, kanal, kapal tidak berubah. Perubahan ditandai `edited_at`; audit hanya mencatat nama field (bukan isinya) |
| Delete | Pelapor | **Batalkan, bukan hapus**: `POST /intake-reports/{id}/cancel` dengan alasan wajib. Record tetap (awal SLA S1, jejak audit). Hanya selama belum bertaut. DB: `CHECK` laporan batal tidak boleh punya `case_id` |
| Masuk antrean | Alarm Center | Laporan belum bertaut tampil di antrean (tanpa yang dibatalkan), diklik → panel kanan: isi laporan, **Buka kasus** (kapal, prioritas, ambil) atau **Tautkan ke kasus aktif** (`POST /intake-reports/{id}/link`) |

Kode error baru: `INTAKE_CANCELLED` (409), `NOT_REPORTER` (403). (`VESSEL_MISMATCH` tidak dipakai: kapal tidak bisa diubah lewat `PUT`.)
No. laporan: `report_no` `LPR-YYYY-NNNNNN` (migrasi `008`), tampil di konfirmasi kirim, "Laporan saya", dan antrean Alarm Center bersama nama pasien (`patient_hint`) dan pelapor (`reporter.full_name`).
Pintasan yang disengaja: tidak ada riwayat revisi isi laporan (hanya `edited_at` + nama field di audit); naikkan jadi tabel revisi append-only bila SOP minta jejak isi.
FE: rute `/quick-reports` (daftar "Laporan saya"), `/quick-reports/new` (menggantikan `/quick-report`), `/quick-reports/:id` (ubah/batalkan). Bingkai ponsel/browser mengikuti ukuran layar (aturan 14a).
