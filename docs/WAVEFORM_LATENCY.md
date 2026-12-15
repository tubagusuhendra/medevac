# Jeda waveform di layar: dari mana asalnya, dan apa yang bisa dilakukan

> **Koreksi 15 Des 2026:** pola "monitor mengirim bergelombang" di bawah ternyata **bukan** sifat
> monitor. Penyebabnya query antrean gateway yang memindai seluruh arsip SQLite (12 detik per panggilan,
> lock dipegang), sehingga ACK ke monitor tertahan. Setelah diperbaiki monitor mengirim tiap 1 detik dan
> jeda di layar median 1,8 detik. Rincian: `docs/HOWTO_GATEWAY_QUEUE.md` §3. Pertanyaan vendor nomor 11
> (interval kirim) tidak perlu dikirim.

Diukur di server dev, 14 Des 2026, monitor Contec `CONTEC1` (kapal VSL-001, kasus MED-2026-000028).
Singkatnya: **jeda ~5-10 detik di strip waveform berasal dari cara monitor mengirim data**, bukan dari
gateway, database, atau browser. Jalur lewat database hanya menambah < 1 detik.

## 1. Jalur data sekarang

```
Monitor Contec ──HL7/MLLP──> Gateway ──HTTP POST──> API ──> PostgreSQL ──NOTIFY──> SSE ──> Browser
 (kapal)                    (antrean SQLite)       (simpan)  (monitor_waveforms)          (ambil ulang paket
                                                                                           10 detik terakhir)
```

Satu pesan HL7 berisi angka vital (OBX tipe NM) dan 14 kanal gelombang (OBX tipe ST, Base64 8-bit).

## 2. Hasil ukur per tahap

| Tahap | Waktu | Sumber ukur |
| --- | --- | --- |
| Monitor mengukur → mengirim pesan | ~2 detik | `ingest_events.received_at - sent_at`; kolom "Selisih jam monitor" di Log kiriman monitor = **-2 detik** |
| **Monitor diam di antara dua kiriman** | **4-9 detik** | jeda `received_at` antar pesan berturut-turut |
| Gateway menerima → meneruskan ke API | ~0,1 detik | log gateway: `DELIVERED` langsung setelah `ACCEPTED` |
| API menyimpan pesan | 0,1-0,7 detik | log API: `POST /v1/ingest/monitor 200 123ms` … `719ms` |
| DB → browser (NOTIFY, SSE, ambil paket) | < 1 detik | |

### Pola kiriman monitor (sampel nyata, jam UTC)

```
tiba_di_gateway  jam_monitor   jeda
11:41:15.067     11:41:13
11:41:15.163     11:41:13      0.10    ← 6 pesan dalam 0,5 detik
 …
11:41:19.241     11:41:17      3.70    ← diam 3,7 detik
 …
11:41:20.235     11:41:18      0.37
11:41:28.971     11:41:26      8.74    ← diam 8,7 detik
```

Monitor mengumpulkan data beberapa detik lalu mengirim 5-7 pesan sekaligus. Di dalam satu kiriman, jam
monitor tetap maju (17, 17, 17, 17, 17, 18), jadi isinya data beberapa detik yang ditahan, bukan pesan ganda.

### Arti "Selisih jam monitor" di Log kiriman monitor

`clock_skew_seconds = sent_at (MSH-7, jam monitor) - received_at (jam server gateway)`.
Nilai **-2 detik** berarti jam monitor 2 detik di belakang jam server pada saat pesan tiba: jam monitor
benar (setelah `INGEST_IGNORE_DEVICE_OFFSET=true`) dan jaringan kapal → server cepat. Kolom ini **tidak**
mengukur jeda antar kiriman. Jeda 4-9 detik tidak terlihat di kolom ini; ukur dengan query di §6.

## 3. Pertanyaan: bisakah langsung gateway → aplikasi → browser (WebSocket) tanpa database?

**Bisa, tapi jedanya tidak hilang.** Browser hanya bisa menggambar data yang sudah dikirim monitor.
Melewati database menghemat paling banyak ~0,5-1 detik dari total ~5-10 detik.

| Data | Harus lewat DB? | Kenapa |
| --- | --- | --- |
| Angka vital (HR, SpO2, NIBP, RR, TEMP) | **Ya** | Tren, "Simpan vital", perekaman vital, rekam medis |
| `ingest_events` (metadata pesan) | **Ya** | Log kiriman monitor dan pemetaan kode memakai tabel ini (kode tak dikenal, jumlah nilai, selisih jam) |
| Gelombang (`monitor_waveforms`) | Tidak wajib | Buffer layar, bukan rekam medis (dihapus setelah `WAVEFORM_RETENTION_HOURS`, default 24 jam) |

Pemetaan kode di Log kiriman monitor **tidak** bergantung pada tabel gelombang. Kalau suatu saat gelombang dikirim
langsung ke browser tanpa disimpan, Log kiriman monitor tetap jalan selama `ingest_events` tetap dicatat.

### Kenapa WebSocket tidak dibangun sekarang

- Untung kecil: < 1 detik dari ~5-10 detik.
- Biaya besar: koneksi baru dengan autentikasi dan cakupan kapal sendiri; pesan harus dibagi ke semua
  proses API (sekarang lewat PostgreSQL `LISTEN/NOTIFY`, tanpa broker baru, keputusan 11 Des); kehilangan
  kemampuan memutar ulang gelombang yang lalu (MON-20).
- SSE yang sudah ada sudah memberi tahu browser dalam < 1 detik setelah data tersimpan.

## 4. Yang dikerjakan

| # | Langkah | Efek | Status |
| --- | --- | --- | --- |
| 1 | Jendela gelombang berakhir di paket terbaru, bukan jam sekarang; badge **TERTUNDA n dtk** | Strip tidak kosong saat data datang terlambat; jeda terlihat jujur | Selesai (`efeebcc`) |
| 2 | Gateway mengirim paralel (`INGEST_DELIVER_WORKERS=4`); API mencari penempatan monitor sekali per detik, bukan per kanal | Gateway tidak tertinggal saat API lambat; API 37 → 23 ms per pesan (lokal) | Selesai (`f17e037`) |
| 3 | Pita gelombang bergulir mulus: data yang datang bergelombang diputar dengan kecepatan tetap | Tidak membeku lalu melompat; jeda tetap ~5-10 detik dan tetap berlabel tertunda | Diusulkan |
| 4 | Tanyakan vendor: bisakah monitor mengirim tiap 1 detik, tanpa menahan data? | Satu-satunya cara jeda turun ke ~2-3 detik | Diusulkan (`PERTANYAAN_VENDOR_CONTEC.md`) |
| 5 | Isi paket gelombang ikut di event SSE (tanpa ambil ulang) | Hemat ~0,5 detik | Opsional, setelah 4 |

## 5. Batas yang harus diketahui pengguna

Strip waveform **bukan** pengganti monitor di samping pasien. Ia menampilkan bentuk gelombang yang
dikirim monitor beberapa detik sebelumnya, belum terkalibrasi (MON-09). Keputusan klinis yang butuh
detik demi detik tetap dari monitor di kapal.

## 6. Cara mengukur ulang (server)

```bash
# jeda antar kiriman monitor (40 detik terakhir)
bash deploy/psql.sh -c "select to_char(received_at,'HH24:MI:SS.MS') as tiba_di_gateway,
  to_char(sent_at,'HH24:MI:SS.MS') as jam_monitor,
  round(extract(epoch from received_at - lag(received_at) over (order by received_at))::numeric,2) as jeda_dtk
  from ingest_events where device_id = (select id from devices where external_id = 'CONTEC1')
  and received_at > now() - interval '40 seconds' order by received_at;"

# waktu proses API per pesan
docker compose logs --since 1m api | grep "POST /v1/ingest/monitor" | grep -o '[0-9]*ms'
```

Catatan: sejak `55bb3bb`, `monitor_waveforms.received_at` = waktu terima gateway, bukan waktu masuk DB.
Untuk jeda gateway → DB, bandingkan log `ACCEPTED` dan `DELIVERED` gateway.
