# Live Patient Monitor — spesifikasi desain

Sumber desain: artboard "9 · Live Patient Monitor" di https://claude.ai/artifact/7YF5MF6Bftdpq7t5G8PcvN
File referensi: `design/live-patient-monitor.dc.html` (markup + logika prototipe, data contoh).

## Cara membaca file desain

- Bagian `<x-dc>` = markup. `{{nama}}` = nilai dari `renderVals()`; `<sc-for list="{{x}}" as="v">` = loop; `<sc-if value="{{x}}">` = kondisional.
- Bagian `<script type="text/x-dc">` = logika: konstanta parameter (`PARAMS_P`, `PARAMS_S`, `PANELS`, `WAVES`), data contoh (`DATA`, `ALARMS`, `SESS`, `GAPS`), dan `renderVals()` yang menghitung state tile, path waveform, dan path grafik riwayat.
- Tweak `state` = `live` | `alarm` | `nodata` hanya untuk contoh tampilan. Di app, state datang dari data nyata.
- File ini tidak bisa dijalankan di luar canvas Claude. Pakai sebagai acuan layout, warna, label, dan aturan state.

## Urutan bagian (atas → bawah)

1. Bar live monitor (header Alarm Center)
2. Kartu Live Patient Monitor: header, baris feed, 6 tile vital utama, 14 tile sekunder
3. Waveform 14 kanal
4. Alarm aktif
5. Grafik vital (riwayat rekaman) + tile ringkasan
6. Legenda state tile (hanya dokumentasi, tidak perlu dibangun)

## A. `LivePatientMonitor`

Desain: artboard "9 · Live Patient Monitor" di canvas. Menggantikan `DeviceTodo` di Site Medic, AC tab Assessment, dan Doctor tab Vital Sign & EKG / Telemedicine, plus bar live monitor di AC. Referensi file: `design/live-patient-monitor.dc.html`. Data: feed `db_monitor` (Contec). Logika UI saja; integrasi HL7 tetap tiket terpisah.

| Bagian | Isi |
| --- | --- |
| Bar live monitor (header AC) | bg `#0B2A2E`; ikon + "Live monitor"; badge LIVE (hijau) / OFFLINE (abu); "N clinics · N beds · N patients"; chip "N alarms" (merah tua); "N unread" (kuning); 3 alarm teratas (badge severity + "klinik/bed: kode"); "sync <waktu>" di kanan |
| Header kartu | "Live Patient Monitor", badge mode LIVE / HYBRID (kuning) / OFFLINE; link Full dashboard; tombol refresh (ikon, `aria-label`). Garis kiri kartu: merah bila ada alarm CRITICAL, hijau bila live normal, abu bila offline |
| Baris feed | badge LIVE + "Feed MySQL db_monitor"; select bed ("Klinik · Bed · pasien"); tombol "Pull into case" (menulis snapshot vital ke case, source DEVICE); chip "N active alarms"; "contec · bed N · <waktu baca>" mono |
| Vital utama (6 tile besar) | HR (#EF4444), SPO2 (#06B6D4), NIBP (#EAB308), RR (#10B981), T1 (#F97316), ETCO2 (#22C55E). Tile: border-top 3px warna parameter, label, dot status, nilai mono 30px, unit, sparkline 28px, "Normal a–b", chip state |
| Vital sekunder (14 tile kecil) | PR, NIBP MEAN, T2, TD, ST-1..3, PVC, ABP1 SYS/MEAN/DIA, ABP2 SYS/MEAN/DIA; nilai mono 18px + chip |
| State tile | LIVE (dot hijau, chip hijau) · ALARM (nilai merah, bg `#FEF2F2`, border `#FCA5A5`) · NO DATA (nilai "—" abu, chip abu) · DATA LAMA (> 60 dtk, dot kuning) · MANUAL (input Site Medic, chip indigo). Ambang dari Admin › Vital parameter thresholds |
| Waveform (2 kolom, tinggi 80) | bg `#07131A`, border `#1E3A40`, grid `#12323A`, garis sweep vertikal + celah 14px; label kiri atas warna trace, skala kanan atas; ECG1–3 teal `#2DD4BF`, PLETH `#38BDF8`, RESP & CH9–CH20 amber `#F5B417`; "NO SIGNAL" bila flat. Render di `<canvas>` (requestAnimationFrame), 25 mm/s |
| Alarm aktif | baris: badge CRITICAL/WARNING/INFO, kode mono, teks, waktu, tombol Ack (→ "Dibaca"); garis kiri warna severity; urut berat → ringan; kosong = "Tidak ada alarm aktif." |

Polling feed 2–5 dtk (TanStack Query `refetchInterval`); waveform dari buffer sampel terakhir. Admin tidak melihat nilai vital (aturan `CLAUDE.md`).

## B. Grafik vital (riwayat rekaman) — `VitalHistoryChart`

Menggantikan blok "Grafik vital" + tile HR/BP/SPO2/RR/TEMP/EKG di tab Assessment Alarm Center (app saat ini: grafik kosong "Belum ada data vital" walau Monitor (langsung) mengirim Nadi/RR).

- **Rentang**: 15 menit · 1 jam (default) · 6 jam · Sejak kasus dibuka. Resolusi 1 menit (≤1 jam), 5 menit (>1 jam, rata-rata per bucket).
- **Small multiples, sumbu X sama**: HR, SpO₂, NIBP (sys garis solid + dia garis 60% opacity), RR, TEMP. Tiap panel: label + satuan + rentang normal kiri, plot tengah, nilai terakhir kanan (merah jika di luar normal).
- **Lapisan plot** (urutan bawah→atas): band sesi rekam (#F0FDF9) → band rentang normal (#F1F5F9) → celah (hatch oranye #FDBA74) → grid → garis → titik merah untuk nilai di luar normal.
- **Strip sesi** di atas panel: tiap `vital_recording_session` jadi blok `HH.MM–HH.MM`; sesi aktif = blok #0F766E "● Merekam".
- **Garis putus** di luar sesi dan pada celah — jangan interpolasi melewati celah.
- **Ringkasan header**: `N titik · N celah · N sesi dalam rentang`.
- **Tile ringkasan (6)**: ambil nilai *live* terbaru bila ada (chip `LIVE · n dtk`), jika tidak nilai rekaman terakhir (chip `REKAMAN · HH.MM`), jika tidak `TIDAK ADA DATA`. Jangan tampilkan "—" selama monitor live mengirim nilai.
- **Empty state**: kotak dashed + tombol "Mulai rekam 15 menit"; teks beda untuk monitor offline vs monitor live tapi belum direkam.
- **API**: `GET /cases/{id}/vitals?from&to&bucket=1m|5m` → `{points:[{t,hr,spo2,sys,dia,rr,temp}], sessions:[{start,end,status}], gaps:[t]}`. Celah = menit dalam sesi tanpa titik (hitung di backend).
- **Catatan temuan app**: riwayat perekaman menunjukkan banyak sesi "0 titik · 15 celah" padahal Monitor (langsung) menerima nilai tiap ±5 dtk → cek job penyimpanan rekaman (ingest per menit) sebelum mengerjakan UI.
