# STATUS.md — Medevac (MEDSA Kapal Pertamina)

Status sprint dan log keputusan. Perbarui setiap akhir hari dan setiap ada keputusan baru.
Aturan kerja ada di `CLAUDE.md`; desain teknis di `docs/TECHNICAL.md`.

## Sprint

- Periode: 30 Nov – 11 Des 2026, 1 engineer fullstack.
- Target: Fondasi + alur demo Tahap 1 (P0.01–P0.04).
- Spec sprint: https://claude.ai/artifact/Urr1uMmthJjk1dCWThmG63

## Status harian

| Hari | Target | Status |
| --- | --- | --- |
| D1 Sen 30 Nov | Repo, skeleton backend (request_id, ApiResponse, error handler), CI | Selesai (BE saja; target `migrate`/`seed`/`gen-client` menyusul D2/D4) |
| D2 Sel 1 Des | Alembic 001–003, constraint/trigger, seed | Selesai (+004 medevac; test constraint di `tests/db` ke `medevac_test`) |
| D3 Rab 2 Des | Auth JWT lengkap + otorisasi + audit | Selesai BE (belum di-commit): login/context/refresh/logout/me, JWKS, `current_principal`/`require_role`, audit auth. `case_access` menyusul D5 bersama endpoint kasus |
| D4 Kam 3 Des | Skeleton frontend, login, pilih konteks, refresh | Selesai FE di `fe/d4-login`: login, pilih peran, refresh diam-diam + single-flight, layout desktop per role, `make gen-client`, CI frontend. PR dibuka setelah `be/d3-auth` di-merge |
| D5 Jum 4 Des | API intake + kasus + aksi | Selesai BE di `be/d5-cases`: `/vessels` (+saran dari nomor), `/ref-codes`, `/intake-reports` (idempotency), `/cases` CRUD baca + `/actions` 8 aksi, test otorisasi + CLAIM paralel. FE `make gen-client` menyusul di `fe/` setelah merge |
| D6 Sen 7 Des | Layar 1 antrean — **Gate 1** | Selesai FE di `fe/d6-queue` (stack di atas `be/d5-cases`): antrean + filter/cari + polling 10 detik, buka/ambil kasus dari laporan, konfirmasi kapal, form catat telepon (saran kapal dari nomor, tautkan ke kasus aktif, idempotency key per form). Klik kasus membuka detail di panel kanan (`?case=<id>`): status, PIC, riwayat, aksi TAKEOVER/ubah prioritas/siap ditutup/tutup/buka kembali/lanjutkan. Nama pengguna di header. Antrean dan laporan belum tertaut memakai cursor paging 50 baris + tombol "Muat lebih banyak" (`useInfiniteQuery`, halaman pertama dipolling 10 detik, baris ganda antar halaman disaring). Lolos axe (0 pelanggaran) di 320–1600 px |
| D7 Sel 8 Des | Master data (didahulukan) | BE (`app/api/v1/master.py`, REST per resource, soft delete, audit, test otorisasi) + FE di cabang satu (di atas `fe/d6-queue`): satu layar master berbasis konfigurasi (`/master/:slug`) untuk RS rujukan, kapal, operator, aset evakuasi, kode operasional: tabel + pencarian di browser, form tambah/ubah, kontak, kode terkunci saat ubah, 409 tampil di field kode. Lolos axe (0 pelanggaran) di 320–1600 px dan uji manual di browser ke backend asli. BE ada di `be/d7-master-data`. PR FE dibuka setelah PR BE di-merge |
| D7b | API pasien, vital, form template, penugasan dokter | Belum mulai (bergeser karena master data) |
| D8 Rab 9 Des | API catatan, sign, addendum, instruksi, ack | Belum mulai |
| D9 Kam 10 Des | Layar 2 + 3 (Site Medic) | Belum mulai |
| D10 Jum 11 Des | Layar 4 dokter, staging — **Gate 2: demo** | Belum mulai |

Urutan potong bila slip: UI addendum → UI REASSIGN → polish mobile. Test otorisasi dan CLAIM tidak boleh dipotong.

## Log keputusan

| Tanggal | Keputusan |
| --- | --- |
| 2026-11-30 | Monorepo `medevac/` dengan `medevac-backend/` dan `medevac-frontend/` |
| 2026-11-30 | Auth: JWT internal RS256 (bukan Keycloak) |
| 2026-11-30 | Semua response memakai amplop generik dengan `request_id` |
| 2026-11-30 | SQLAlchemy 2 sync + psycopg 3 (bukan async) |
| 2026-11-30 | Dev pakai PostgreSQL lokal (tanpa Docker); semua config dari `medevac-backend/.env` (template `.env.example`), tanpa default di kode |
| 2026-11-30 | Tim 1 orang; layar RME, simulator GPS, Lapor Cepat offline ke sprint berikutnya |
| 2026-12-01 | Kode status/enum di DB & API bahasa Inggris (mis. `REJECTED`), label UI bahasa Indonesia; pemetaan di `docs/TECHNICAL.md` §5 |
| 2026-12-01 | Test integrasi memakai DB terpisah `TEST_DATABASE_URL` (di-reset tiap run), tidak pernah DB dev |
| 2026-12-01 | Sementara masih new development: perubahan skema langsung di migrasi 001–004, tanpa migrasi baru (pengecualian aturan 12 sampai ada keputusan). Baris `vessel_contacts` tetap as is |
| 2026-12-01 | Branch BE dan FE dipisah (`be/<tiket>`, `fe/<tiket>`) agar PR mudah dibaca |
| 2026-12-01 | FE: TypeScript 7 (terbaru). `openapi-typescript` (peer TS ^5) tidak dipasang di project; `make gen-client` menjalankannya terisolasi lewat `npx` dengan TS 5 sendiri. Lint pakai oxlint + `tsc` (bawaan scaffold Vite 8) |
| 2026-12-01 | Skill `frontend-ui-engineering` (addyosmani/agent-skills) ditambahkan; dipakai bersama `frontend-design` untuk layar/komponen UI. Warna lewat token di `src/index.css`, tanpa hex/px arbitrer di komponen |
| 2026-12-02 | FE: `crypto.randomUUID()` tidak ada di halaman HTTP non-localhost (bukan secure context), sehingga login di staging lewat `http://IP` gagal sebelum request terkirim dengan pesan "Tidak dapat terhubung ke server". Diganti helper `lib/uuid.ts` (fallback `crypto.getRandomValues`); jangan memakai API yang hanya ada di secure context tanpa fallback |
| 2026-12-02 | Staging tanpa domain: HTTP lewat IP server, `COOKIE_SECURE=false` (di HTTP browser membuang cookie `Secure`). `deploy/seed.sh [N]` mengisi user, master data, dan N kasus sintetis; idempoten; menolak jalan bila `COOKIE_SECURE=true` kecuali `ALLOW_SEED=true`. Password dan token tidak terenkripsi di HTTP: hanya jaringan internal/VPN dan data sintetis |
| 2026-12-02 | Deploy: Docker Compose (db + migrate one-shot + api + nginx). Satu origin lewat nginx (`/` SPA, `/v1` ke API) sehingga tanpa CORS dan cookie `SameSite=Strict` tetap berlaku. Rahasia (password DB, kunci JWT) dibuat `deploy/setup.sh` di server, tidak di image maupun git. TLS lewat reverse proxy host (Caddy). Backup `deploy/backup.sh` |
| 2026-12-01 | Rate limit login dihitung dari `audit_events` (tanpa Redis); `sid` di JWT menautkan access token ke refresh family |
| 2026-12-01 | Kolom ERD (langsung di 001/003; masih new development, belum ada migrasi tambahan): user punya no. HP; 6 role tetap; STR di profil dokter, SIP per tempat praktik (`doctor_sips`); pasien punya data detail (jabatan, perusahaan, kontak darurat, dll.); jenis ID pasien NIK/nomor kru/paspor/buku pelaut; instruksi dokter teks bebas; `attachments` dan `case_position_snapshots` dibuat; mode aset HELICOPTER/BOAT/AMBULANCE |
| 2026-12-01 | Kasus di luar cakupan dibalas 404 (bukan 403) agar keberadaan tidak bocor; kasus tanpa kapal terverifikasi hanya terlihat oleh cakupan semua kapal |
| 2026-12-01 | Guard MARK_READY "konsultasi selesai" lewat env `MARK_READY_REQUIRES_CONSULTATION_DONE` (TODO SOP). REOPEN sementara hanya Alarm Center |
| 2026-12-01 | Koneksi DB memakai `timezone=UTC` agar semua waktu di API keluar UTC |
| 2026-12-01 | FE "Simpan dan ambil kasus" = 2 request (intake lalu `POST /cases` dengan `claim`). Bila langkah kedua gagal, laporan tetap tersimpan dan muncul di antrean sebagai laporan belum tertaut. Menautkan ke kasus yang sudah ber-PIC tidak menjalankan CLAIM/TAKEOVER |
| 2026-12-01 | Endpoint backend, rute frontend, dan query param bahasa Inggris (`/login`, `/select-context`, `?case=`); label UI tetap bahasa Indonesia |
| 2026-12-01 | `next_cursor` hanya terisi bila ada halaman berikutnya (repository ambil `limit + 1`); tidak ada halaman kosong di akhir. Diuji di browser dengan 120 kasus: 50 → 100 → 120, tombol hilang sendiri |
| 2026-12-01 | FE master data: satu komponen layar (`features/master/`) + satu `ResourceDef` per resource (kolom, field, zod, adapter bertipe ke client ter-generate). Resource baru = satu definisi, bukan layar baru. Sub-menu yang belum ada tampil nonaktif (hanya di layar lebar) |
| 2026-12-01 | FE: `QueryClient` tidak mengulang request untuk error 4xx (hanya jaringan/5xx, sekali) |
| 2026-12-01 | FE: `QueryClient` dibuat per mount `App` (bukan modul), agar cache tidak bocor antar test |
| 2026-12-01 | Performa antrean: migrasi `005` (dua index) memangkas `GET /v1/cases` 153 → 8 ms di 50 ribu kasus. Temuan terbuka: polling infinite query me-refetch semua halaman yang sudah dimuat (linear: 5 halaman ≈ 57 ms/107 KB per 10 detik, 40 halaman ≈ 528 ms/853 KB) |
| 2026-12-02 | Bug: durasi antrean tidak berhenti saat kasus ditutup. Perbaikan: `closed_at` di `CaseOut` (dari event `CLOSE`), durasi berhenti di situ dan jalan lagi setelah `REOPEN` |
| 2026-12-02 | Satu branch `feat/d8-case-open-flow` memuat FE + BE agar mudah diuji; branch/PR lama (#4–#10) tidak diubah |
| 2026-12-02 | Penugasan dokter: dokter jaga hanya disarankan (utama dulu), Alarm Center memilih; menugaskan butuh PIC; `DECLINE` tanpa fallback otomatis ke cadangan; dokter membaca kasus lewat penugasan (bukan kapal) |
| 2026-12-02 | Posisi GPS: snapshot manual + "belum tersedia" sampai P0.06 (`vessel_positions` belum dibuat) |
| 2026-12-03 | Tampilan mengikuti ukuran layar, bukan peran: ponsel = tampilan ponsel (mockup), browser = tampilan browser (`ResponsiveLayout`). Rute dan folder berbahasa Inggris (`/quick-report`, `features/quick-report/`); aturan 14/14a di CLAUDE.md |
| 2026-12-03 | Lapor Cepat CRUD (SPEC §15): no. laporan `LPR-YYYY-NNNNNN` dari sequence DB (migrasi `008`, pola sama `case_no`, data lama diberi nomor urut `received_at`). Pelapor ubah/batal selama belum bertaut kasus; batal = soft (alasan wajib), audit ubah hanya nama field. Antrean Alarm Center menampilkan no. laporan, pasien (`patient_hint`), dan pelapor. Rute FE `/quick-reports`, `/quick-reports/new`, `/quick-reports/:id`; `/quick-report` dialihkan |
| 2026-12-03 | Desain CRUD Lapor Cepat diubah ke pola yang sama dengan antrean kasus dan master data: satu menu, tabel list (bukan kartu) + tombol "+ Tambah" di header, panel kanan untuk tambah dan ubah (form sama, `report` null = tambah), baris terpilih di `?item=<id>`. List pakai cursor paging 20/halaman. Di ponsel baris yang diklik mengganti layar daftar dengan form (bukan panel di sebelah). Rute `/quick-reports/new` dan `/quick-reports/:id` dihapus, diganti satu rute `/quick-reports`. Pola ini dijadikan aturan wajib di TECHNICAL.md §"Pola layar CRUD" untuk layar baru |
| 2026-12-03 | Main.html review: tambah `intake_reports.reporter_name` (migrasi `009`, kolom baru) untuk "Nama pelapor" di form catat telepon — berbeda dari `entered_by`/operator yang mengisi. Fieldset "Kasus aktif di kapal ini" dibuat dinamis: judul menyebut kode kapal, setiap opsi menyebut status dan berapa lama kasus itu dibuka (sesuai mockup) |
| 2026-12-03 | Toast global (`src/lib/toast.ts` + `Toaster`, dirender sekali di `App`): "Laporan saya" membandingkan baris antar poll (10 detik) dan memunculkan toast "Lapor Cepat LPR-... sudah menjadi kasus MDS-..." begitu `IntakeOut.case` terisi, supaya baris yang pindah urutan tidak terbaca sebagai hilang. `IntakeOut` dapat field `case` (id + case_no saja, tanpa isi klinis) lewat relationship `IntakeReport.case` (viewonly) |
