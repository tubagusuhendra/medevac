Langkah 2 handoff selesai di feat/design-handoff, commit 4da30e3 (belum di-push). make lint dan make test hijau: backend 188 lulus, frontend 157 lulus.

 Berkas yang berubah:
 - medevac-frontend/src/features/cases/domain.ts (baru): aturan kasus dari §4 dan semua aksi §5 sebagai fungsi murni. Efek tiap aksi saya ambil langsung dari handler tombol di prototype-logic.js,
   bukan dari tabel ringkas.
     - Penurunan status: workflowOf (sama dengan Ma()), editableBySiteMedic, dan displayStatus untuk "Info Returned".
     - Penanda dan urutan: isCritical, sisa menit dan pelanggaran SLA, serta urutan P1→P4 lalu Kritis→Stabil.
     - alarmPrimaryAction: label tombol utama header Alarm Center per status.
     - apply(kasus, aksi) untuk A2, A3, A5–A11, dan A13–A16. Hasilnya kasus berikutnya beserta entri timeline, work log, dan audit, atau kode error tetap (CASE_LOCKED, VALIDATION_ERROR,
       DOCTOR_REQUIRED, REASON_REQUIRED, INVALID_TRANSITION).

 Test yang ditambah: domain.test.ts, 46 unit test.
 - Seluruh tabel workflowOf, semua penanda turunan, dan setiap aksi A2–A16 beserta penolakannya.
 - Alur penuh §8.9 dijalankan di atas aturan murni.
 - Uji mutasi: saat saya sengaja melonggarkan dua aturan (syarat dokter saat eskalasi, aturan serah terima), 3 test gagal. Artinya test benar-benar menjaga aturan itu.

 Hal yang belum:
 - A1, A4, A12, dan A17 belum masuk domain. Ini sengaja: keempatnya tidak mengubah status (buat draft, hapus draft, isi otomatis rekomendasi, tambah work log), jadi dikerjakan bersama layar dan
   backend.
 - Satu perbedaan prototipe dengan backend nanti:
     - Di prototipe, dokter bisa "Submit to Alarm Center" kapan saja selama belum pernah submit. Domain FE mengikuti prototipe.
     - Backend di langkah 3 akan menambah syarat status Escalated, karena dokter hanya mendapat kasus lewat eskalasi.
 - Close Case wajib Closure Notes, mengikuti default §9 yang diberi tanda TODO(SOP).

 Langkah 3 adalah backend: model dan migrasi kolom kasus dari REQUIREMENTS §0.1 (pasien, vital, geo, field, review, clinical, evacuation, work log, timeline, audit), service aksi §7, serta test
 transisi dan otorisasi. Ini langkah terbesar dan mengubah skema. Model status lama (NEW_REPORT, AWAITING_PIC, …) akan diganti status baru (New, Assigned, …), sesuai aturan bahwa web adalah source of
 truth. Lanjut?