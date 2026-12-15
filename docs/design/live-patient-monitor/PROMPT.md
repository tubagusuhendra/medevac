# Prompt untuk agent code

Salin teks di bawah ke Claude Code (jalankan dari root repo `medevac`). Taruh folder ini di `docs/design/live-patient-monitor/` dulu.

---

Implementasikan desain **Live Patient Monitor** dan **Grafik vital (riwayat rekaman)** di frontend MEDSA.

Bahan:
- `docs/design/live-patient-monitor/SPEC.md` — spesifikasi (warna, ukuran, state, aturan).
- `docs/design/live-patient-monitor/design/live-patient-monitor.dc.html` — prototipe referensi (markup + logika contoh). Bukan kode untuk disalin; terjemahkan ke komponen React repo ini.

Aturan kerja:
1. **Baca dulu kode yang sudah ada**: halaman Alarm Center tab Assessment (blok "Perekaman vital", "Monitor (langsung)", "Grafik vital", tile HR/BP/SPO2/RR/TEMP/EKG), bar "TODO · Live monitor", model/endpoint vital & rekaman di backend, serta `CLAUDE.md` dan `TECHNICAL.md`. Ikuti konvensi repo (struktur folder, TanStack Query, Tailwind/shadcn, client API ter-generate, amplop `ApiResponse`).
2. **Sesuaikan desain dengan data yang benar-benar ada.** Parameter, endpoint, atau field yang belum ada di backend: tampilkan state NO DATA / OFFLINE sesuai SPEC, jangan buat data palsu. Catat yang belum ada di ringkasan akhir.
3. **Investigasi dulu sebelum UI grafik riwayat**: di app, sesi rekam sering berisi "0 titik · N celah" walau Monitor (langsung) menerima nilai tiap ±5 detik. Cari penyebab di job/service penyimpanan rekaman, jelaskan temuannya, perbaiki bila jelas dan kecil; bila tidak, laporkan dan lanjutkan UI.
4. Tile ringkasan memakai nilai live terbaru bila ada, lalu nilai rekaman terakhir, lalu "TIDAK ADA DATA" — tidak boleh "—" selama monitor live mengirim nilai.
5. **Otorisasi**: Admin tidak boleh melihat nilai vital (aturan `CLAUDE.md`). Pastikan dicek di backend, bukan hanya disembunyikan di UI.
6. Jangan bangun ingest HL7 baru. Jangan refactor kode yang tidak terkait.
7. Komponen yang diharapkan (nama boleh disesuaikan konvensi): `LiveMonitorBar`, `LivePatientMonitor` (tile + waveform `<canvas>` + alarm), `VitalHistoryChart` (small multiples SVG/canvas), `VitalSummaryTiles`. Pasang di AC tab Assessment; komponen harus bisa dipakai ulang di Site Medic dan Doctor.
8. Uji: unit test fungsi state tile (LIVE/ALARM/NO DATA/DATA LAMA/MANUAL), pemisahan segmen garis di celah, dan pemilihan sumber nilai tile ringkasan. `make lint` dan `make test` harus hijau.

Selesai dengan ringkasan: file yang diubah, endpoint yang dipakai/ditambah, bagian SPEC yang belum bisa dibangun dan alasannya, serta temuan soal rekaman kosong.
