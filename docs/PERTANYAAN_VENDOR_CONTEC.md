# Pertanyaan untuk vendor Contec

Untuk monitor pasien Contec seri CMS. Mohon sebutkan juga **model dan versi firmware** yang
dimaksud.

Kami membuat aplikasi MEDSA yang membaca data monitor Contec (HL7 2.4) dan menampilkannya untuk
dokter di evakuasi medis kapal Pertamina. Kami tidak mau menebak, jadi mohon konfirmasi hal di bawah.
Contoh pesan mentah dari monitor kami lampirkan terpisah.

Mohon dijawab per nomor. Kalau belum ada jawabannya, tulis "belum ada".

## Pertanyaan

**1. Daftar kode.** Mohon tabel resmi semua kode (angka dan gelombang): nama, satuan, rentang nilai.
Khususnya: kode berapa untuk **SpO₂**, **napas (RR)**, dan **nadi (PR)**?

**2. Kecepatan gelombang.** Berapa titik per detik untuk tiap gelombang? Dugaan kami 256 untuk
EKG/Pleth dan 128 untuk RESP/ABP. Benar?

**3. Skala gelombang.** Nilai 0–255 pada gelombang itu sama dengan berapa mV (EKG) atau mmHg (ABP)?

**4. Nama gelombang EKG.** Gelombang kode 1, 2, 7, 9–13 namanya tampil `?`, `?2`, `?3`, dst. Itu
lead EKG yang mana (I, II, III, aVR, aVL, aVF, V)?

**5. Tensi (NIBP).** Hasil tensi terakhir dikirim ulang di setiap pesan. Bagaimana membedakan
pengukuran **baru** dari yang **diulang**?

**7. ID monitor.** ID pesan selalu `CONTEC1-9999` dan nama perangkat kosong. Bisakah tiap monitor
diberi ID atau nomor seri unik lewat menu?

**8. Zona waktu.** Jam dikirim dengan `+0800`, padahal monitor di WIB (+0700). Bisa diubah di menu?

**9. Karakter khusus.** Satuan seperti `°C` sampai ke kami sebagai `?`

**10. Koneksi putus.** Apakah monitor menunggu balasan (ACK), dan apakah pesan dikirim ulang kalau
koneksi putus?

**11. Interval kirim.** Monitor mengirim 5-7 pesan sekaligus lalu diam 4-9 detik (diukur di server
kami). Apakah monitor bisa diatur mengirim **tiap 1 detik** tanpa menahan data? Di menu mana? Ini
menentukan seberapa "langsung" gelombang tampil untuk dokter.

## Yang kami minta dikirimkan

1. Dokumen resmi protokol HL7 Contec untuk model dan firmware tersebut (termasuk tabel kode).
2. Kalau ada: penjelasan format gelombang.

## Kontak

Pengirim: tim MEDSA (isi nama dan kontak sebelum dikirim).

---

## Catatan internal tim MEDSA (hapus sebelum dikirim)

| Jawaban | Tiket |
|---|---|
| 2, 3 | MON-09 (laju dan skala gelombang, hapus "BELUM TERKALIBRASI") |
| 4 | MON-10, MON-29 (nama lead di `CHANNELS` frontend, kanal ABP) |
| 1, 9 | MON-11, MON-27 (pemetaan kode, satuan, SpO₂/RR) |
| 5, 6 | MON-25, MON-26 (tensi berulang, deteksi demo) |
| 7, 8, 10 | MON-18, MON-24 (ID monitor, jam, ACK/kirim ulang) |
| 11 | Jeda waveform di layar (`docs/WAVEFORM_LATENCY.md`) |

Pertanyaan detail lama (OBX-7, urutan paket gelombang, kode ABP 16/17/19/20, interval kirim, ukuran
pesan) dihapus dari versi kirim; tanyakan lisan kalau vendor bisa menjawab hal teknis.
