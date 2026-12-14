# Pertanyaan untuk vendor Contec (monitor CMS, HL7 dan gelombang)

Disusun 14 Des 2026 dari data yang sudah mengalir di staging MEDSA. Contoh `OBX-7` di pertanyaan 5
berasal dari pesan contoh uji kami, bukan dari monitor di kapal. Dikirim ke vendor Contec atau
distributor di Indonesia. Hasilnya menutup tiket **MON-09, MON-10, MON-11, MON-29** di
`docs/NEXT_TICKETS.md` dan pertanyaan terbuka 3 dan 4 di `docs/specs/GATEWAY_CONTEC.md`.

Isi di bawah hanya fakta teknis protokol. Tidak ada data pasien. Nilai pada contoh sengaja
dibulatkan atau disingkat.

## 1. Konteks singkat

MEDSA (sistem evakuasi medis kapal Pertamina) menerima HL7 dari monitor pasien Contec lewat TCP
(MLLP) dan menampilkan nilai vital serta gelombang bagi dokter dan Alarm Center. Layar klinis
memakai data ini, jadi kami tidak ingin menebak arti kode atau skala.

Perangkat: Contec patient monitor seri CMS (HL7 `2.4`, `ORU^R01^ORU_R01`). Mohon sebutkan model
dan versi firmware yang dimaksud jawaban Bapak/Ibu, supaya kami cocokkan dengan unit di kapal.

## 2. Yang sudah kami terima (terukur)

**Header.** `MSH-3` dan `MSH-4` kosong. `MSH-10` bernilai `CONTEC1-9999` dan **sama di setiap pesan**
(tidak unik). `MSH-12` = `2.4`, `MSH-18` = `UNICODE UTF-8`. Waktu `MSH-7` diberi offset `+0800`
walaupun monitor berada di zona WIB (UTC+7); jam dindingnya benar WIB.

**Laju kirim.** Kira-kira 1 pesan per detik per monitor.

**Gelombang (OBX bertipe `ST`).** Isinya Base64 dari deretan byte 0 sampai 255. Setiap pesan membawa
14 kanal, dan setiap kanal datang tepat 1 paket per detik (selang rata-rata 1,00 detik):

| Kode OBX-3 | Nama yang tertulis | Byte per paket |
|---|---|---|
| 14 | `RESP` | 128 |
| 15 | `Pleth` | 256 |
| 16, 17, 19, 20 | `ABP` (keempatnya sama) | 128 |
| 1, 2, 7 | `?` | 256 |
| 9, 10, 11, 12, 13 | `?2`, `?3`, `?4`, `?5`, `?6` | 256 |

Dalam 1 menit, kanal 1, 2, 7, 9 sampai 13 punya 26 sampai 46 nilai byte berbeda (sinyal hidup), jadi
bukan kanal kosong. Kode `1` dan `2` juga muncul sebagai angka (`1^HR`, `2^PVC`, tipe `NM`).

**Angka (OBX bertipe `NM`).** Kode, nama, dan satuan yang kami lihat:

| Kode | Nama | Satuan | | Kode | Nama | Satuan |
|---|---|---|---|---|---|---|
| 1 | HR | bpm | | 34, 37, 45, 48 | ABP_S | mmHg |
| 2 | PVC | /min | | 35, 38, 46, 49 | ABP_M | mmHg |
| 4, 5, 6 | ST-1, ST-2, ST-3 | mV | | 36, 39, 47, 50 | ABP_D | mmHg |
| 18 | PR | bpm | | 42 | EtCO? | mmHg |
| 21, 22 | T1, T2 | `?` | | 56 | CO | L/min |
| 23 | TD | `?` | | 57 | CI | L/min/m? |
| 24, 25, 26 | NIBP_S, NIBP_M, NIBP_D | mmHg | | 58 | TBW | `?` |
| 59 | CO? apnea | rpm | | | | |

Kode untuk SpO₂ dan RR belum kami ketahui dengan pasti (lihat pertanyaan 8).

## 3. Pertanyaan

Mohon dijawab per nomor. Untuk tiap pertanyaan kami tulis **kenapa penting** dan **apa yang berubah**
di MEDSA setelah dijawab.

### A. Gelombang (paling mendesak)

**1. Laju sampel tiap kanal gelombang (Hz): mohon konfirmasi dugaan kami.**
Satu paket per detik berisi 256 byte (Pleth, kanal 1, 2, 7, 9 sampai 13) dan 128 byte (RESP, ABP).
Dugaan kami: **256 sampel per detik** untuk Pleth dan kanal EKG, **128 sampel per detik** untuk RESP
dan ABP, satu byte per sampel.

Dasar dugaan (dari data monitor uji, yang menampilkan HR 80 bpm dan RR 20 rpm konstan):
- Pleth: puncak denyut berjarak 193, 191, 193 sampel. Pada 256 Hz itu 0,75 detik = **80 bpm**, sama
  dengan HR di layar. Pada 128 Hz hasilnya 40 bpm, tidak cocok.
- Kanal 12: garis dasar datar dengan puncak tajam setinggi 60 satuan tiap 192 sampel (256 Hz = 80 bpm),
  bentuk khas kompleks QRS, dengan irama yang sama dengan Pleth.
- RESP: satu siklus napas (naik, puncak, turun) = 384 sampel = 3,0 detik pada 128 Hz = **20 rpm**, sama
  dengan RR di layar.

*Penting:* hitungan ini hanya kuat karena nilai monitor uji konstan, dan belum kami uji pada pasien
dengan HR yang berubah. Mohon konfirmasi laju sampel resmi per kanal.
*Berubah:* label "BELUM TERKALIBRASI" hilang untuk sumbu waktu dan gelombang dapat dibaca terhadap detik.

**2. Skala amplitudo tiap kanal.**
Satu angka byte (0 sampai 255) sama dengan berapa mV (EKG), berapa mmHg (ABP), dan apakah ada offset
atau titik nol? Apakah Pleth dan RESP hanya relatif (tanpa satuan)?
*Penting:* tinggi gelombang tidak boleh dibaca sebagai nilai ukur sebelum ini jelas.

**3. Nama kanal kode 1, 2, 7, 9, 10, 11, 12, 13.**
Kanal mana yang EKG lead I, II, III, aVR, aVL, aVF, V, dan seterusnya? Mengapa namanya tampil
`?`, `?2`, `?3`, dan seterusnya, dan apakah bisa dikirim nama sebenarnya? Apakah kanal ini berubah
isi bila elektroda atau mode EKG diganti?
Yang kami lihat: kanal 12 (dan kanal serupa) memiliki garis dasar datar dengan puncak tajam (bentuk QRS)
yang beririsan dengan irama HR, jadi kami menduga ini kanal EKG. Kami **tidak** tahu leadnya.
*Penting:* menamai lead yang salah menyesatkan pembacaan klinis, jadi MEDSA menampilkan kanal ini
sebagai `CH1`, `CH2`, dan seterusnya dengan tanda "belum dikonfirmasi". Cukup sebutkan nama lead per kode.

**4. Kanal ABP 16, 17, 19, 20.**
Pada sampel yang kami lihat, kanal 16, 19, dan 20 berisi deretan byte yang sama persis dalam satu detik,
dan kanal 17 berada pada rentang nilai yang sama (sekitar 81 sampai 120) dengan bentuk yang sedikit
berbeda. Apakah ini satu sinyal tekanan arteri yang dikirim ke beberapa kanal (misalnya karena monitor
uji dalam mode demo), atau empat transduser berbeda? Apa arti keempat kode itu?

**5. Arti `OBX-7` (kolom rentang acuan).**
Pada contoh pesan yang kami pakai untuk uji, baris gelombang membawa `OBX-7` berbentuk `51^4` dan
baris angka membawa `120^50`. Apa arti dua angka itu pada baris gelombang dan pada baris angka
(batas alarm, rentang tampilan, skala, penguatan, baseline, atau hal lain)?

**6. Urutan dan kehilangan paket gelombang.**
Cap waktu paket (`OBX-14`) hanya sampai detik, dan monitor mengirim sedikit lebih dari satu paket per
detik, sehingga dua paket satu kanal kadang membawa detik yang sama. Kami mengurutkannya dengan waktu
terima di server, dan pada data uji sambungan antar paket mulus (selisih nilai di sambungan 0 sampai 6
dari rentang 0 sampai 255, sedangkan urutan yang salah memberi selisih 47 sampai 102).
Pertanyaan: (a) apakah ada nomor urut paket atau penanda lain yang menyatakan paket mana mengikuti
paket mana; (b) apakah paket dijamin tanpa celah dan tanpa tumpang tindih bila koneksi tidak putus;
(c) bila satu paket hilang, apakah sampel berikutnya kembali menyambung dari kondisi sebelumnya, atau
ada titik awal baru? *Penting:* kami memutus garis gambar bila satu paket tidak datang, dan ingin
memastikan itu perilaku yang benar.

### B. Angka vital dan kode parameter

**7. Daftar resmi kode OBX-3.**
Mohon dokumen HL7 resmi (atau tabel) yang memetakan kode angka dan kode gelombang ke parameter,
satuan, dan rentang nilai, untuk model yang kami pakai. Kode `1^HR` dan `2^PVC` memakai nomor yang sama
dengan gelombang `1^?` dan `2^?`. Apakah itu disengaja, dan apakah pembeda yang benar adalah tipe
OBX-2 (`NM` atau `ST`)?
*Berubah:* kami menyusun pemetaan dari dokumen resmi, bukan dari dugaan nama.

**8. Kode SpO₂ dan laju napas (RR).**
Pada daftar nama di bagian 2, kami tidak melihat baris bernama `SpO2` atau `RR` (nama kode 17 dan 20
tidak terbaca, hanya terlihat sebagai gelombang `ST`). Kami sementara memetakan kode `17` sebagai SpO₂
(satuan `%`) dan kode `20` sebagai laju napas (satuan `rpm`) dari nilai yang masuk, tanpa dokumen
yang menyatakannya. Mohon dipastikan: kode berapa yang membawa SpO₂, laju napas, dan PR, dan apa
nama serta satuannya?

**9. Karakter khusus pada satuan dan nama.**
`MSH-18` menyatakan `UNICODE UTF-8`, tetapi satuan tiba sebagai `?` (misalnya `°C`, `L/min/m²`,
`EtCO₂`). Apakah karakter itu memang dikirim sebagai `?`, atau ada pengaturan encoding di monitor
atau di jaringan yang harus kami ikuti?

**10. Pengukuran NIBP.**
Monitor mengirim hasil NIBP terakhir di **setiap pesan**, dengan waktu ukur (`OBX-14`) tetap pada
pengukuran lama (misalnya kemarin pukul 10.23) sampai ada pengukuran baru. Apakah itu perilaku normal?
Apakah ada penanda "pengukuran baru" atau status hasil (`OBX-11`) yang membedakan nilai baru dari nilai
yang diulang?
*Berubah:* kami hanya menyimpan nilai dengan waktu ukur baru dan tidak ingin menampilkan tensi lama
seolah nilai sekarang.

**11. Mode demo atau simulasi.**
Pada monitor uji kami semua nilai konstan: HR 80, RR 20, SpO₂ 94, T1 36,5, T2 36,7, TD 0,2. Apakah ini
mode demo, dan bagaimana mengenalinya dari pesan (bukan dari layar)? Nilai konstan di lapangan akan
tampak seperti pasien nyata.

### C. Identitas, waktu, dan koneksi

**12. Identitas monitor.**
`MSH-3` dan `MSH-4` kosong, dan `MSH-10` bernilai `CONTEC1-9999` di setiap pesan. Kami memakai awalan
`CONTEC1` dari `MSH-10` sebagai ID monitor. Apakah itu nama perangkat yang bisa diubah di menu monitor
(nomor bed atau ID unik), dan apakah ada nomor seri yang dikirim? Kami butuh pembeda tetap karena ada
beberapa monitor di beberapa kapal.

**13. Offset waktu.**
Waktu dikirim dengan `+0800` walaupun jam dinding WIB. Apakah offset itu tetap dari firmware atau
bisa diatur (zona waktu atau offset UTC) di menu? Saat ini kami mengabaikan offset itu di sisi kami.

**14. Sambungan dan ACK.**
Apakah monitor menunggu ACK (`AA`) sebelum mengirim pesan berikutnya? Bila ACK tidak datang atau
koneksi putus, apakah pesan yang belum dikonfirmasi dikirim ulang, dan dengan `MSH-10` yang sama atau
berbeda? Berapa lama jeda sebelum mencoba menyambung lagi, dan bila alamat server ditolak, apakah
monitor mencoba terus-menerus?

**15. Frekuensi kirim.**
Interval kirim bisa diatur (manual menyebut "Sending interval", satuan detik). Berapa nilai yang
didukung, dan apakah laju paket gelombang ikut berubah? Kami merencanakan 1 detik.

**16. Batas ukuran pesan.**
Satu pesan lengkap dengan 14 kanal gelombang berukuran sekitar 6 sampai 7 KB. Berapa ukuran
maksimum pesan yang mungkin dikirim monitor bila ada lebih banyak kanal atau modul?

## 4. Lampiran yang kami minta

1. Dokumen protokol HL7 resmi Contec untuk model dan firmware yang dipakai (termasuk tabel kode OBX).
2. Satu contoh pesan lengkap yang valid dari monitor, termasuk baris gelombang, dengan data
   sintetis atau monitor tanpa pasien.
3. Bila ada: dokumen format gelombang (Base64, 8-bit, laju sampel) dan petunjuk menyetel offset waktu.

## 5. Apa yang berubah di MEDSA setelah dijawab

| Jawaban | Tiket | Perubahan |
|---|---|---|
| 1, 2, 6 | MON-09 | Isi laju sampel dan skala, label "BELUM TERKALIBRASI" dihapus, sumbu waktu dan amplitudo dibaca |
| 3, 4, 5 | MON-10, MON-29 | Ganti `CHn` dengan nama lead di `CHANNELS` (frontend), tandai `confirmed`, rapikan kanal ABP |
| 7, 8, 9 | MON-11, MON-27 | Pemetaan kode dari dokumen resmi, normalisasi satuan, kode SpO₂ dan RR |
| 10, 11 | MON-25, MON-26 | Perlakuan NIBP berulang dan deteksi mode demo |
| 12, 13, 14, 15, 16 | MON-18, MON-24 | Identitas monitor, pengaturan waktu, ACK dan pengiriman ulang |

## 6. Kontak

Pengirim: tim MEDSA (isi nama dan kontak sebelum dikirim).
Jawaban mohon dibalas per nomor pertanyaan. Bila sebagian belum tersedia, cukup tulis "belum ada",
agar kami tahu mana yang harus diukur sendiri dengan alat pembanding.
