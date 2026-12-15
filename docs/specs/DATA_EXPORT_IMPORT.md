# Spec — Export / Import data (master data) dan Export laporan

Status: **DISETUJUI** (keputusan Q9–Q13 di §7) · Tiket: P1.14 master, P1.16 laporan (`docs/NEXT_TICKETS.md`) · Requirement induk: ADM-02..11, ADM-15, RPT-01.

## 1. Tujuan dan batas

Produksi butuh cara memindahkan dan memelihara **master data** tanpa SQL manual:
- **Go-live:** isi master produksi (kapal, kontak, RS rujukan, aset evakuasi, kode operasional, pengguna + cakupan,
  jadwal dokter, perangkat) dari file yang disiapkan tim operasi, atau dari staging yang sudah divalidasi.
- **Pemeliharaan:** ubah banyak baris sekaligus (mis. 40 RS rujukan, jadwal dokter sebulan) lewat spreadsheet.
- **Arsip/serah terima:** ambil salinan master saat ini dalam format yang bisa dibaca manusia.

**Di luar fitur ini (sengaja):**

| Data | Kenapa tidak lewat export/import aplikasi | Jalannya |
| --- | --- | --- |
| Kasus, event, work log, audit, catatan klinis, lampiran | Event dan audit **append-only** (CLAUDE.md aturan 8); impor kasus bisa memalsukan riwayat medis dan jejak audit | Tidak bisa diimpor. Backup/restore utuh: `pg_dump` + mirror bucket MinIO (`deploy/backup.sh`, P1.15) |
| Laporan kasus untuk dibaca (Excel/PDF) | Bukan master; isinya hasil query dengan redaksi per role | Export laporan §6 (hanya export, tidak ada import) |
| Password, hash password, refresh token, kunci JWT, kredensial MinIO | Rahasia (CLAUDE.md aturan 5, 6) | Tidak pernah diekspor/diimpor. Pengguna baru memakai password default dari config lalu wajib menggantinya sendiri (IMP-12) |
| Data kasus sintetis staging → produksi | Aturan 13: produksi data nyata, staging data sintetis | Dilarang. Hanya master yang dipindah |

## 2. Entitas yang didukung

Kunci alami (natural key) dipakai untuk mencocokkan baris antar-lingkungan; **UUID tidak dipakai** (beda di tiap
lingkungan). Urutan = urutan impor (induk dulu).

| # | Sheet | Tabel | Kunci alami | Kolom | Catatan |
| --- | --- | --- | --- | --- | --- |
| 1 | `ref_codes` | `ref_codes` | `code_group` + `code` | label, sort_order, active | Kode dipakai di data kasus: kode yang sudah ada **tidak bisa dihapus**, hanya `active=false` |
| 2 | `vessels` | `vessels` | `code` | name, timezone, active | `timezone` divalidasi IANA (`Asia/Jakarta`) |
| 3 | `vessel_contacts` | `vessel_contacts` | `vessel_code` + `phone` | label, active | Telepon dinormalisasi E.164 (`+62…`) |
| 4 | `referral_facilities` | `referral_facilities` | `code` | name, facility_type, address, city, lat, lon, phone, emergency_phone, email, has_emergency, has_helipad, capabilities (dipisah `;`), active | `facility_type`, `capabilities` dicek ke `ref_codes` |
| 5 | `referral_contacts` | `referral_facility_contacts` | `facility_code` + `phone` | name, role, active | |
| 6 | `asset_operators` | `asset_operators` | `code` | name, active | |
| 7 | `operator_contacts` | `asset_operator_contacts` | `operator_code` + `phone` | name, role, active | |
| 8 | `transport_assets` | `transport_assets` | `registration` | operator_code, mode, home_base, medical_level, capacity, range_nm, night_capable, active | |
| 9 | `users` | `users` | `username` | full_name, phone, is_active | **Tanpa kolom password.** User baru mendapat password default dari config dan wajib menggantinya saat login pertama (IMP-12) |
| 10 | `user_scopes` | `user_role_scopes` | `username` + `role_code` + `vessel_code` + `starts_at` | ends_at | `vessel_code` kosong = semua kapal. Tumpang tindih ditolak DB (migrasi `011`) |
| 11 | `doctor_profiles` | `doctor_profiles` | `username` | specialty | User harus ada (sheet 9) dan punya scope `DOCTOR` |
| 12 | `duty_shifts` | `duty_shifts` | `username` + `starts_at` + `duty_type` | ends_at, vessel_code | Waktu ISO 8601 dengan zona (`2027-01-05T08:00+07:00`), disimpan UTC |
| 13 | `devices` | `devices` | `vendor` + `external_id` | model, type | |
| 14 | `device_assignments` | `device_assignments` | `vendor` + `external_id` + `installed_at` | vessel_code, removed_at | `verified_at` **tidak** diimpor (hanya dari konfirmasi Site Medic, BP-01). Tumpang tindih ditolak DB |
| 15 | `gateway_vessels` | `gateway_vessels` + `gateway_vessel_ips` | `vessel_code` | status (`ACTIVE`/`INACTIVE`), public_ips (dipisah `;`) | Kapal harus ada. IP divalidasi IPv4/IPv6; satu IP hanya untuk satu kapal (PK DB). Daftar IP di file **menggantikan** daftar IP kapal itu (IMP-07 tidak berlaku untuk IP: IP adalah allowlist, bukan riwayat) |
| 16 | `gateway_devices` | `gateway_devices` | `vendor` + `external_id` | max_msg_per_min, status | Perangkat harus ada (menu Perangkat) |
| 17 | `measure_codes` | `measure_code_map` | `source` + `source_code` | measure_code, unit | `measure_code` dicek ke `ref_codes` grup `MEASURE`. Hapus pemetaan tetap lewat layar (impor tidak menghapus) |

Menyusul saat tabelnya ada: `form_templates` (P1.08, berversi, impor selalu sebagai `DRAFT`), `sla_rules` (P1.04),
ambang GPS (P1.07). Kolom audit (`updated_at`, `updated_by`) tidak diimpor; diisi server.

### 2.1 Pembagian per menu

Export/import ada di **masing-masing menu** master (keputusan produk). Satu file = satu menu; sheet anak ikut file
induknya karena di layar juga diedit bersama.

| Menu (layar) | Slug | Sheet dalam file | Bergantung pada (harus sudah ada di DB) |
| --- | --- | --- | --- |
| Kode operasional | `ref-codes` | `ref_codes` | — |
| Kapal | `vessels` | `vessels`, `vessel_contacts` | — |
| RS rujukan | `referral-facilities` | `referral_facilities`, `referral_contacts` | Kode operasional (jenis, kemampuan) |
| Operator aset | `asset-operators` | `asset_operators`, `operator_contacts` | — |
| Aset evakuasi | `transport-assets` | `transport_assets` | Operator aset |
| Perangkat | `devices` | `devices`, `device_assignments` | Kapal |
| Pengguna | `users` | `users`, `user_scopes`, `doctor_profiles` | Kapal |
| Jadwal dokter | `duty-shifts` | `duty_shifts` | Pengguna (dokter), Kapal |
| Integrasi perangkat → Kapal & monitor | `gateway-vessels` | `gateway_vessels`, `gateway_devices` | Kapal, Perangkat |
| Integrasi perangkat → Kode parameter | `measure-codes` | `measure_codes` | Kode operasional (`MEASURE`) |

Urutan isi master produksi saat go-live: Kode operasional → Kapal → RS rujukan → Operator aset → Aset evakuasi →
Perangkat → Pengguna → Jadwal dokter → Integrasi perangkat (Kapal & monitor, Kode parameter).

Tidak ada export/import untuk "Tinjauan data perangkat" (data operasional, bukan master) dan kartu Admin
yang belum punya API. Perubahan IP kapal lewat impor tercatat audit seperti lewat layar, karena IP adalah
kontrol akses gateway (GATEWAY_CONTEC B2).

## 3. Requirement fungsional

### 3.1 Export

| ID | Requirement |
| --- | --- |
| EXP-01 | Export **per menu**: tombol Export di setiap layar master mengunduh `.xlsx` untuk entitas menu itu saja, beserta sheet anaknya (§3.4), + sheet `_manifest`. Isi = semua baris entitas itu (bukan hanya yang tampil di halaman/filter), termasuk yang nonaktif. |
| EXP-02 | `_manifest`: `menu` (slug), `schema_version` (mis. `1`), `exported_at` (UTC), `exported_by` (username), lingkungan (host dari `PUBLIC_URL`), versi aplikasi (git SHA bila tersedia), jumlah baris per sheet. |
| EXP-03 | Kolom memakai kunci alami (§2), bukan UUID. Header baris 1 = nama kolom stabil (bahasa Inggris, sama dengan template). |
| EXP-04 | **Template per menu dari aplikasi** = satu-satunya format yang diterima (Q11): workbook menu itu dengan header saja + sheet `_help` (arti kolom, wajib/opsional, nilai yang diizinkan dari `ref_codes` saat diunduh, format tanggal/telepon, contoh satu baris). Data awal produksi diisi tim operasi di template ini. |
| EXP-05 | Perlindungan formula/CSV injection: sel teks yang diawali `=`, `+`, `-`, `@`, tab, CR diberi awalan `'` saat ekspor (OWASP CSV Injection). |
| EXP-06 | Setiap ekspor tercatat audit `EXPORT_MASTER` (menu, jumlah baris per sheet, checksum SHA-256 file). Nama file: `medevac-<menu>-<env>-<YYYYMMDD-HHMM>.xlsx`, mis. `medevac-vessels-prod-20270105-0830.xlsx`. |
| EXP-07 | Tidak ada kolom rahasia di file mana pun (password, hash, token, `token_version`). Ditest. |

### 3.2 Import

| ID | Requirement |
| --- | --- |
| IMP-01 | Import **per menu**: tombol Import di setiap layar master menerima workbook menu itu saja (export/template menu yang sama; round-trip export → edit → import). File menu lain (dikenali dari `_manifest.menu`) ditolak `IMPORT_WRONG_MENU`. |
| IMP-02 | **Dua langkah wajib**: (1) *validasi/dry-run* menghasilkan pratinjau, (2) *terapkan* memakai `import_id` dari langkah 1. Tidak ada impor langsung tanpa pratinjau. |
| IMP-03 | Pratinjau per sheet: jumlah **Baru / Diubah / Tetap / Error**, dan per baris yang berubah: nilai lama → baru. Baris error: nomor baris Excel, kolom, pesan Indonesia. |
| IMP-04 | Bila ada **satu error** di sheet mana pun, tombol Terapkan nonaktif. Tidak ada impor sebagian. |
| IMP-05 | Terapkan berjalan dalam **satu transaksi** sesuai urutan §2: semua berhasil atau tidak ada yang berubah. Constraint DB (unique, exclusion, FK) tetap jadi penjaga terakhir; pelanggaran dipetakan ke error baris, bukan 500. |
| IMP-06 | Mode **upsert** per kunci alami: baris baru dibuat, baris yang ada diubah. Sheet yang tidak ada di file = tidak disentuh. |
| IMP-07 | **Tidak pernah menghapus.** Baris yang ada di DB tapi tidak ada di file tetap ada; untuk menonaktifkan, isi `active=false` / `is_active=false` / `ends_at`. |
| IMP-08 | Kunci alami tidak bisa diubah lewat impor (kode, registrasi, username). Mengubah kode = buat baris baru + nonaktifkan yang lama. |
| IMP-09 | Referensi diselesaikan lewat kunci alami: ke sheet lain di file yang sama (mis. kapal baru + kontaknya) atau ke data menu lain yang **sudah ada di DB** (mis. aset → operator, jadwal → dokter). Referensi ke data yang belum ada → error baris "Operator `HELI-01` belum ada; impor menu Operator aset dulu". |
| IMP-10 | Validasi sama dengan endpoint master yang ada (schema Pydantic `XxxIn` yang sama, bukan aturan kedua): wajib/panjang/rentang lat-lon/E.164/IANA timezone/kode di `ref_codes`/duplikat kunci di dalam file. |
| IMP-11 | `_manifest.schema_version` harus didukung; versi lain ditolak dengan pesan jelas. Kolom tak dikenal ditolak (sama seperti `extra=forbid`). |
| IMP-12 | User baru dari impor mendapat **password default** dari config `IMPORT_DEFAULT_PASSWORD` (env, tanpa default di kode, min. 12 karakter; tidak pernah ditulis ke file, log, atau respons API) dan ditandai `must_change_password = true`. Impor tidak pernah menerima kolom password. User yang sudah ada tidak diubah password-nya. Hasil impor menampilkan daftar user baru agar Admin membagikan password default lewat kanal terpisah. |
| IMP-12a | Login dengan `must_change_password = true` berhasil tetapi sesi hanya boleh: ganti password sendiri, logout, dan baca profil sendiri. Endpoint lain dibalas 403 `PASSWORD_CHANGE_REQUIRED`. FE langsung membuka layar "Ganti password". |
| IMP-12b | Endpoint baru ganti password sendiri (`POST /v1/auth/password`: password lama + baru): password baru wajib beda dari yang lama dan dari `IMPORT_DEFAULT_PASSWORD`, aturan panjang sama dengan reset Admin. Sukses → `must_change_password = false`, `token_version` naik (sesi lain berakhir), audit `USER_PASSWORD_CHANGE`. Juga dipakai user biasa kapan saja. |
| IMP-13 | Mengubah `user_scopes` atau menonaktifkan user lewat impor menaikkan `token_version` user itu (sesi lama berakhir), sama seperti lewat layar. |
| IMP-14 | Hasil terapkan tercatat audit `IMPORT_MASTER` (import_id, checksum file, jumlah baru/diubah per sheet, pelaku) + satu audit per baris yang berubah dengan nilai lama → baru (sama seperti edit lewat layar). |
| IMP-15 | Pratinjau kedaluwarsa setelah 30 menit atau bila master berubah sejak validasi (versi/`updated_at` dicek ulang saat terapkan) → minta validasi ulang. |
| IMP-16 | Impor yang sama diterapkan dua kali = baris "Tetap" semua (idempoten), tidak ada audit perubahan palsu. |

### 3.3 Akses dan UI

| ID | Requirement |
| --- | --- |
| IE-01 | Hanya role **Admin Sistem** (`ADMIN`), dicek di backend. Role lain 403 `FORBIDDEN_ROLE`. Admin tetap tidak bisa membaca isi RME (master tidak berisi RME). |
| IE-02 | Di header setiap layar master (sebelah "+ Tambah"): tombol **Export** dan menu **Import** (Unduh template · Unggah file). Unggah membuka panel/dialog pratinjau di layar yang sama (tabel per sheet: Baru/Diubah/Tetap/Error, nilai lama → baru) → **Terapkan** dengan konfirmasi "N baris akan berubah" → list menu itu dimuat ulang. Tombol hanya tampil untuk Admin Sistem (tetap dicek di backend). |
| IE-03 | Riwayat impor/ekspor per menu: tanggal, pelaku, file (nama + checksum), ringkasan jumlah. Dari audit, hanya baca, di bawah menu Import ("Riwayat"). |
| IE-04 | Error API memakai `AppError` dengan kode stabil: `IMPORT_INVALID_FILE`, `IMPORT_SCHEMA_VERSION`, `IMPORT_HAS_ERRORS`, `IMPORT_EXPIRED`, `IMPORT_CONFLICT` (master berubah sejak validasi), `IMPORT_WRONG_MENU`, `PASSWORD_CHANGE_REQUIRED`, `PASSWORD_REUSED`. |

## 4. Non-fungsional

| ID | Requirement |
| --- | --- |
| IE-10 | Batas file 5 MB dan 20.000 baris total (config `IMPORT_MAX_BYTES`, `IMPORT_MAX_ROWS`); lebih besar → 422. Validasi + terapkan 10.000 baris < 30 detik. |
| IE-11 | Parser tahan file berbahaya: hanya `.xlsx` (cek isi, bukan ekstensi), tolak makro/`.xlsm`, batas ukuran setelah unzip (zip bomb), formula dibaca sebagai teks (tidak dievaluasi). |
| IE-12 | File unggahan tidak disimpan permanen: pratinjau disimpan di DB (`data_imports`: id, checksum, ringkasan, payload hasil parse, expires_at) lalu dihapus setelah terapkan/kedaluwarsa. File asli tidak disimpan. |
| IE-13 | Tidak ada isi baris di log aplikasi (nomor telepon, nama = data pribadi). Log hanya import_id, jumlah, durasi. |
| IE-14 | Test integrasi: round-trip (export → import tanpa perubahan = 0 berubah), error tiap aturan validasi, transaksi gagal di tengah = tidak ada yang berubah, user non-Admin 403, file berbahaya ditolak, tidak ada kolom rahasia di export. |

## 5. Rancangan teknis singkat (untuk diskusi, bukan final)

- Library: `openpyxl` (baca/tulis `.xlsx`, mode `read_only`, tanpa evaluasi formula). Dependency baru (Q10).
  Kolom telepon dan kode ditulis sebagai teks (format `@`) agar Excel tidak mengubah `+62…` jadi angka.
- API per menu (`{menu}` = slug layar yang sudah ada: `vessels`, `devices`, `duty-shifts`, `referral-facilities`,
  `asset-operators`, `transport-assets`, `ref-codes`, `users`, `gateway-vessels`, `measure-codes`):
  `GET /v1/admin/data/{menu}/export`, `GET /v1/admin/data/{menu}/template`,
  `POST /v1/admin/data/{menu}/imports` (multipart → pratinjau + `import_id`),
  `POST /v1/admin/data/{menu}/imports/{import_id}/apply`, `GET /v1/admin/data/{menu}/imports` (riwayat).
- FE: satu komponen tombol Export/Import di `ResourceScreen` (`features/master/MasterPage.tsx`), dipakai otomatis
  oleh semua tab master dan layar Users; tidak ada layar terpisah.
- Satu modul `services/data_transfer.py`: daftar entitas (§2) sebagai tabel deklaratif (sheet, model, kunci alami,
  kolom, schema `XxxIn` yang sudah ada). Tidak ada kerangka generik di luar itu.
- Migrasi baru: tabel `data_imports` (IE-12) dan kolom `users.must_change_password boolean NOT NULL DEFAULT false` (IMP-12).
- Config baru: `IMPORT_DEFAULT_PASSWORD`, `IMPORT_MAX_BYTES`, `IMPORT_MAX_ROWS` (di `.env.example`, compose, CI).

## 6. Export laporan (Reports)

### 6.1 Kondisi sekarang (dicek di kode, 7 Des 2026)

| Bagian | Keadaan | Masalah |
| --- | --- | --- |
| `GET /v1/reports/cases`, `/evacuations`, `/referrals` (`api/v1/reports.py`, `repositories/reports.py`) | Satu query `ORDER BY created_at DESC LIMIT 1000`, **tanpa pagination** | Lebih dari 1000 kasus dalam periode → baris lama **hilang tanpa pemberitahuan** |
| Evacuation & Referral | Disaring di Python **setelah** `LIMIT 1000` | Evakuasi/rujukan di luar 1000 kasus terbaru tidak muncul walau ada |
| Filter kasus laporan | Hanya cakupan kapal + periode + prioritas | **Draft Site Medic yang belum dikirim dan draft yang dihapus (`deleted_at`) ikut terhitung** di tabel dan KPI (beda dengan `GET /cases`) |
| Tombol Export Excel | Hanya mencatat audit (`POST /reports/export`) | **Tidak ada file yang diunduh** |
| Tombol Export PDF / Print | Audit + `window.print()` | Mencetak halaman, terpotong pada baris yang sudah dimuat |

### 6.2 Requirement

| ID | Requirement |
| --- | --- |
| RX-01 | Export file per laporan dari layar Reports: Case Report (RPT-03), Evacuation Report (RPT-04), Hospital Referral (RPT-08), Ringkasan KPI (RPT-02); SLA Report (RPT-05/06) menyusul P1.04/P1.05. Format **`.xlsx`** (sama dengan master, Q10). PDF tetap lewat Print browser. |
| RX-02 | Isi file = **semua baris** sesuai filter dan pencarian yang aktif di layar (periode, kapal, prioritas, kata cari), bukan hanya halaman yang tampil. Batas keras 50.000 baris (config `REPORT_EXPORT_MAX_ROWS`); di atasnya → 422 `EXPORT_TOO_LARGE` "Persempit periode". |
| RX-03 | Redaksi sama dengan tabel di layar dan dikerjakan di **query backend** (RPT-09): Viewer tanpa nama pasien, NIP, dan isi klinis; kolomnya tidak ada di file (bukan dikosongkan). Ditest per role. |
| RX-04 | Sheet `_filter` di file: filter yang dipakai, waktu ekspor (UTC + WIB), pelaku, role, jumlah baris. Header kolom bahasa Indonesia sesuai label layar; kode status ditulis dengan label UI (`TECHNICAL.md` §5). Waktu ditulis WIB (`Asia/Jakarta`) dengan format tanggal Excel, bukan teks. |
| RX-05 | Audit `EXPORT_REPORT` dicatat **oleh backend saat file dibuat** (laporan, format, filter, jumlah baris, checksum), bukan oleh panggilan terpisah dari FE. `POST /reports/export` tetap untuk Print. |
| RX-06 | Perlindungan formula injection sama dengan EXP-05. File dikirim `Content-Disposition: attachment`, `Cache-Control: no-store`; tidak disimpan di server. |
| RX-07 | Nama file: `medevac-<laporan>-<since>_<until>-<YYYYMMDD-HHMM>.xlsx`. |
| RX-08 | Hak akses = hak baca laporan (Alarm Center, Viewer; cakupan kapal). Role lain 403. |

### 6.3 Prasyarat

Pagination, pencarian, dan perbaikan filter laporan (draft/terhapus tidak ikut, filter evakuasi/rujukan di SQL)
dikerjakan terpisah di branch `feat/my-cases-paging` (tiket P1.17). Export memakai query yang sama dengan tabel
(filter + pencarian), hanya tanpa batas halaman.

## 7. Keputusan yang dibutuhkan

| # | Pertanyaan | Keputusan |
| --- | --- | --- |
| Q9 | Siapa boleh export/import master? | **Diputuskan: Admin Sistem saja** |
| Q10 | Format file? | **Diputuskan: `.xlsx`** (dependency `openpyxl`) |
| Q11 | Sumber data awal produksi? | **Diputuskan: template yang diunduh dari aplikasi** (EXP-04) diisi tim operasi; format template ditentukan aplikasi |
| Q12 | Password pengguna baru dari impor? | **Diputuskan: password default dulu, lalu diganti sendiri oleh user** (IMP-12, 12a, 12b) |
| Q13 | Persetujuan orang kedua sebelum impor? | **Diputuskan: tidak perlu**; cukup pratinjau + audit |

## 8. Rencana kerja (setelah spec disetujui)

1. BE: migrasi (`data_imports`, `must_change_password`) → ganti password sendiri + blokir `PASSWORD_CHANGE_REQUIRED` (IMP-12a/b) → test.
2. BE: `services/data_transfer.py` (export + template) → test round-trip + EXP-07.
3. BE: import validasi/pratinjau → terapkan dalam satu transaksi + audit → test IMP/IE-14.
4. FE: `make gen-client` → tombol Export/Import + dialog pratinjau di `ResourceScreen` (semua menu master + Users) + layar "Ganti password" (wajib saat login pertama, juga dari menu profil).
5. Laporan (P1.16, setelah P1.17 di-merge): RX export `.xlsx` per laporan → FE tombol Export Excel mengunduh file.
6. Docs: `TECHNICAL.md` (endpoint, kode error, config), `deploy/README.md` (alur isi master produksi saat go-live).
