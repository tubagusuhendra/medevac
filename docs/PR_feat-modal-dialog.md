# PR: modal konfirmasi, Alarm Center sebagai Site Medic, panel resize, perbaikan CI

Base: `feat/my-cases-paging` (7 commit di atasnya). Buka PR ini **setelah** PR `feat/geo-location` dan `feat/my-cases-paging` di-merge, lalu ubah base ke `feat/design-handoff`.

## Ringkasan

| # | Perubahan | Commit |
| --- | --- | --- |
| 1 | `window.confirm` diganti modal konfirmasi di 4 tempat | `8df6edd`, `c7d550f` |
| 2 | Perbaikan 3 job CI (backend, frontend, docker) | `b9035ce`, `f6f850d` |
| 3 | Alarm Center yang juga Site Medic bisa membuat, mengisi, mengirim, dan menghapus kasusnya sendiri | `fe1351d` |
| 4 | Panel Case queue, My cases, Escalated queue bisa digeser; teks kartu lebih kecil | `480d931` |
| 5 | Panel form kanan di Master data dan User bisa digeser | `84b0a0d` |

## 1. Modal konfirmasi

- `lib/confirm.ts` + `components/ConfirmDialog.tsx` (native `<dialog>` + `showModal()`), dipasang sekali di `App.tsx`.
- Menggantikan `window.confirm` di: hapus draft (Site Medic dan Alarm Center), hapus lampiran, hapus jadwal dokter, lepas perangkat dari kapal.
- Fokus awal di **Batal** (Enter tidak langsung menghapus), Esc dan klik di luar dialog = batal, fokus kembali ke tombol pemicu, tombol merah untuk aksi yang tidak bisa dibatalkan.
- Konfirmasi hapus role di layar User sudah dari awal berupa panel di dalam halaman; tidak diubah.

## 2. Perbaikan CI

| Job | Penyebab | Perbaikan |
| --- | --- | --- |
| backend | `Settings` mewajibkan `S3_*` dan `ATTACHMENT_*` sejak P1.02, tapi `ci.yml` tidak mengisinya, sehingga aplikasi gagal start (exit 4) | Env ditambahkan, plus MinIO sementara sebagai step, jadi 10 test lampiran berjalan di CI. `pg_isready -U ci` menghilangkan pesan `role "root" does not exist` |
| frontend | Test HEIC memakai `new Response(new Blob(...))`; `Blob` jsdom tidak cocok dengan `Response` Node (`stream is not a function`) | Body request tiruan diganti string. Kode aplikasi tidak berubah |
| docker | Job menimpa `.env` hasil `setup.sh` dengan 3 variabel, sehingga `MINIO_ROOT_USER`/`PASSWORD` hilang | `.env` dipertahankan, `sed` hanya mengganti `PUBLIC_URL` dan `COOKIE_SECURE` |

Tanpa default baru di kode `Settings` (sesuai CLAUDE.md). Job docker diuji ulang di worktree bersih: `compose config`, build, `up --wait`, smoke test lulus.

## 3. Alarm Center sebagai Site Medic (ACS-01..04)

Keputusan produk: kasus emergensi tidak boleh tertahan karena harus ganti peran.

- `POST /v1/cases/drafts` menerima `ALARM_CENTER` **hanya bila akun yang sama punya scope `SITE_MEDIC` aktif** (dicek di DB, bukan klaim JWT). Kapal default dari scope aktif, boleh diganti dalam cakupan scope Alarm Center; scope semua kapal wajib memilih kapal. Body opsional baru: `{vessel_id}`.
- Pembuat mengisi form Site Medic penuh selama draft/Pending Information. `SUBMIT_ASSESSMENT` langsung **di-claim oleh pembuat** (`ASSIGNED`, PIC = pembuat), termasuk submit ulang setelah `REQUEST_INFO`.
- `DELETE /v1/cases/{id}` untuk draft milik sendiri juga diizinkan untuk peran ini.
- Tidak ada perluasan hak ke kasus orang lain: tetap hanya bagian `review`/`evacuation`; draft orang lain 404; kasus terkirim tidak bisa dihapus.
- `cases.source = ALARM_CENTER` dan `created_by` = pembuat. **Tanpa migrasi.**
- FE: tombol "+ New Emergency Case" (muncul bila `session.contexts` berisi `SITE_MEDIC`), dialog pilih kapal, daftar "Draft saya", form Site Medic dipakai ulang di workspace Alarm Center; pengguna tetap di Alarm Center.
- Dokumen: `REQUIREMENTS.md` (ACS-01..04), `TECHNICAL.md` §6.

## 4 dan 5. Panel yang bisa digeser

- `components/ResizableAside.tsx`: tarik garis di tepi panel, atau fokus lalu panah (±16 px, Home/End, klik dua kali = bawaan). Pola WAI-ARIA window splitter. Lebar disimpan per panel di `localStorage` (angka lebar saja).
- Panel kiri (Case queue, My cases, Escalated queue): 240 sampai 560 px dari `lg`. Panel form kanan (Master data + User, satu lebar bersama): 320 sampai 720 px dari 1360 px, dibatasi ukuran window agar tabel list tidak terpotong.
- Kartu: nama pasien 13 px dan boleh dua baris (sebelumnya terpotong), nomor kasus 11 px.
- `src/test-setup.ts` membersihkan `localStorage`/`sessionStorage` setelah tiap test; tanpa itu lebar panel bocor antar test. Test "tidak menulis token ke web storage" tetap berlaku.

## Perubahan API (client sudah di-generate)

- `POST /v1/cases/drafts`: body opsional `{vessel_id}`; role `ALARM_CENTER` diterima (dengan syarat di atas).
- `DELETE /v1/cases/{id}`: role `ALARM_CENTER` diterima untuk draft sendiri.
- `openapi.json` dan `schema.d.ts` diperbarui. **Backend dan frontend harus di-deploy bersamaan.**

## Cara menguji

```bash
cd medevac-backend && uv run pytest          # 255 lulus (10 test lampiran butuh MinIO + TEST_S3_BUCKET)
cd medevac-frontend && npm run lint && npm run test   # 148 lulus
```

Uji manual:
1. Akun dengan role Alarm Center **dan** Site Medic (mis. beri `alarm1` scope Site Medic lewat layar User): Alarm Center → "+ New Emergency Case" → pilih kapal → isi nama + lokasi → Submit. Kasus langsung `Assigned` dan milik Anda. Buat draft lagi → Delete → modal → Hapus draft.
2. Akun Alarm Center biasa: tombol tidak muncul; `POST /v1/cases/drafts` membalas 403.
3. Hapus lampiran / draft / jadwal dokter / lepas perangkat: muncul modal, Batal dan Esc tidak menghapus.
4. Geser panel di Case queue, My cases, dan form Master data/User; reload, lebar bertahan.

Sudah diuji di Chrome (Playwright, dev lokal): alur Alarm Center end-to-end termasuk delete, modal (fokus, Esc, backdrop), drag/keyboard/persist panel, dan batas lebar di 1440/1600 px.

## Risiko dan hal yang perlu diperhatikan

- **Keamanan:** hak tulis baru untuk Alarm Center dibatasi tiga syarat sekaligus (scope Site Medic aktif di DB, pembuat draft, status editable). Ada test untuk tiap syarat dan untuk penolakan di luar itu. Mohon direview oleh orang kedua.
- **Laporan:** kasus ini bertanda `source=ALARM_CENTER`. Bila ada laporan atau dashboard yang memakai `source` untuk memisahkan kasus lapangan dari telepon, perlu dicek.
- **Deploy:** setelah `git pull`, jalankan `docker compose up -d --build` (tanpa migrasi baru). Untuk uji GPS di HP tetap perlu HTTPS (`deploy/HTTPS.md`).
- **Di luar PR ini:** P1.14 export/import master, P1.16 export laporan, P1.15 backup lengkap (lihat `docs/STATUS.md`).
