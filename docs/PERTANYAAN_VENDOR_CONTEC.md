# Pertanyaan untuk vendor Contec

Disusun 14 Des 2026. Untuk monitor pasien Contec seri CMS. Versi bahasa sederhana, nomor
pertanyaan sama dengan versi sebelumnya (1 sampai 16).

Dokumen ini berisi fakta teknis saja. Tidak ada data pasien.

## Latar belakang singkat

Kami membuat aplikasi MEDSA untuk evakuasi medis kapal Pertamina. Aplikasi ini menerima data dari
monitor pasien Contec dan menampilkannya untuk dokter. Karena dipakai untuk keputusan medis, kami
tidak mau menebak arti kode atau ukurannya. Kami ingin memastikan lebih dulu dengan Bapak/Ibu.

Mohon sebutkan juga **model dan versi firmware** monitor yang Bapak/Ibu maksud, supaya kami
cocokkan dengan monitor di kapal.

## Yang sudah kami lihat dari monitor

**Cara monitor mengirim data.** Monitor mengirim data pakai format HL7 versi 2.4, kira-kira **satu
pesan tiap detik**. Dua hal yang kami perhatikan:
- Kolom nama perangkat kosong, dan ID pesannya selalu `CONTEC1-9999` (sama di semua pesan).
- Jam di pesan diberi tanda zona `+0800`, padahal monitor ada di zona WIB (UTC+7). Jam di layar
  monitor sendiri benar WIB.

**Gelombang.** Tiap pesan membawa **14 gelombang**. Tiap gelombang datang tepat **satu paket per
detik**. Isi paket: deretan angka 0 sampai 255, satu angka satu titik gelombang.

| Kode | Nama yang tertulis | Titik per paket |
|---|---|---|
| 14 | RESP | 128 |
| 15 | Pleth | 256 |
| 16, 17, 19, 20 | ABP | 128 |
| 1, 2, 7 | `?` (nama tidak terbaca) | 256 |
| 9, 10, 11, 12, 13 | `?2`, `?3`, `?4`, `?5`, `?6` | 256 |

Gelombang kode 1, 2, 7, 9 sampai 13 terlihat hidup: dalam satu menit ada 26 sampai 46 nilai yang
berbeda. Jadi bukan saluran kosong. Kode 1 dan 2 juga dipakai untuk angka biasa (1 = HR, 2 = PVC).

**Angka yang kami lihat** (kode, nama, satuan):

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

Tanda `?` artinya karakter khusus (seperti °C) sampai ke kami sebagai tanda tanya.

## Pertanyaan

Mohon dijawab sesuai nomor. Kalau belum ada jawabannya, tulis saja "belum ada".

### A. Gelombang (paling mendesak)

**1. Berapa titik gelombang per detik? Mohon benarkan atau koreksi dugaan kami.**
Dugaan kami:
- **256 titik per detik** untuk Pleth dan gelombang kode 1, 2, 7, 9 sampai 13,
- **128 titik per detik** untuk RESP dan ABP.

Kenapa kami menduga begitu (dari monitor uji yang menampilkan HR 80 dan napas 20 tetap):
- Pleth: jarak antar denyut sekitar 193 titik. Kalau 256 titik per detik, itu 0,75 detik, yaitu
  **80 denyut per menit**, sama dengan HR di layar. Kalau 128 titik per detik, hasilnya 40, tidak cocok.
- Gelombang kode 12: datar, lalu ada puncak tajam tiap 192 titik. Bentuknya mirip detak jantung di
  EKG, dan iramanya sama dengan Pleth (80 per menit).
- RESP: satu napas penuh (naik lalu turun) = 384 titik = 3 detik kalau 128 titik per detik, yaitu
  **20 napas per menit**, sama dengan layar.

Catatan jujur: hitungan ini hanya bisa dipercaya karena monitor uji kami menampilkan angka yang tidak
berubah. Belum kami uji pada pasien yang denyutnya berubah-ubah.
*Setelah dijawab:* kami bisa menampilkan gelombang dengan skala waktu yang benar.

**2. Satu angka gelombang (0 sampai 255) sama dengan berapa?**
Untuk EKG: berapa mV? Untuk ABP: berapa mmHg? Ada titik nol atau pergeseran (offset)? Apakah Pleth
dan RESP memang tanpa satuan (hanya bentuk)?
*Kenapa penting:* sebelum ini jelas, kami hanya menampilkan **bentuk** gelombang, bukan tingginya.
Tinggi gelombang tidak boleh dibaca sebagai nilai ukur.

**3. Nama gelombang kode 1, 2, 7, 9, 10, 11, 12, 13 itu apa?**
Gelombang EKG yang mana: lead I, II, III, aVR, aVL, aVF, V, atau yang lain? Kenapa namanya tampil
`?`, `?2`, `?3`, dan seterusnya, dan bisakah dikirim nama aslinya?
Yang kami lihat: gelombang ini datar lalu ada puncak tajam, mirip EKG. Tapi kami **tidak tahu**
lead yang mana.
*Kenapa penting:* salah menamai lead bisa membuat dokter salah membaca. Karena itu kami menampilkannya
dengan nama netral (`CH1`, `CH2`, dan seterusnya) dan tulisan "belum dikonfirmasi". Cukup tuliskan
nama lead untuk tiap kode.

**4. Kode ABP 16, 17, 19, 20 itu apa saja?**
Pada contoh yang kami lihat, kode 16, 19, dan 20 tampak sangat mirip (kemungkinan sama), dan kode 17
sedikit berbeda dengan rentang nilai yang sama (sekitar 81 sampai 120). Kami belum yakin karena
sebagian contoh yang kami salin terpotong. Apakah satu sinyal tekanan arteri dikirim ke beberapa kode
(misalnya karena monitor dalam mode demo), atau memang empat sensor berbeda? Apa arti tiap kode?

**5. Apa arti isi kolom ke-7 (`OBX-7`)?**
Pada contoh pesan uji kami, baris gelombang berisi `51^4` dan baris angka berisi `120^50`. Apa arti
angka-angka itu: batas alarm, rentang tampilan, skala, atau hal lain?

**6. Bagaimana urutan paket gelombang, dan bagaimana kalau ada yang hilang?**
Jam di paket hanya sampai detik, dan kadang dua paket dari gelombang yang sama punya detik yang
sama. Kami mengurutkannya dengan jam terima di server, dan pada data uji sambungannya mulus.
Mohon dijawab:
- (a) Apakah ada nomor urut paket atau tanda lain yang menunjukkan paket mana yang menyusul paket mana?
- (b) Kalau koneksi tidak terputus, apakah paket dijamin tidak ada yang hilang dan tidak ada yang dobel?
- (c) Kalau satu paket hilang, apakah paket berikutnya menyambung dari kondisi sebelumnya, atau mulai
  dari awal?

*Kenapa penting:* kami memutus garis gambar kalau satu paket tidak datang, supaya tidak ada gelombang
palsu yang menyambung. Kami ingin memastikan itu cara yang benar.

### B. Angka dan kode

**7. Mohon daftar resmi arti semua kode.**
Mohon dokumen resmi atau tabel yang menjelaskan kode (angka maupun gelombang), parameter, satuan, dan
rentang nilainya untuk model yang kami pakai. Kode 1 dan 2 dipakai untuk dua hal: angka (`1^HR`,
`2^PVC`) dan gelombang (`1^?`, `2^?`). Apakah itu memang disengaja, dan apakah cara membedakannya
dengan tipe baris (`NM` untuk angka, `ST` untuk gelombang)?
*Setelah dijawab:* kami memakai daftar resmi, bukan menebak dari nama.

**8. Kode berapa untuk SpO₂, napas (RR), dan nadi (PR)?**
Di daftar nama di atas kami tidak melihat baris bernama SpO₂ atau RR. Sementara ini kami menganggap
kode **17 = SpO₂** (satuan %), dan kode **20 = napas** (satuan rpm). Itu hanya dugaan dari nilai yang
masuk, bukan dari dokumen. Mohon dipastikan kode, nama, dan satuan yang benar untuk SpO₂, RR, dan PR.

**9. Kenapa karakter khusus muncul sebagai `?`?**
Pesan menyatakan memakai UTF-8, tapi satuan seperti `°C` dan `L/min/m²` sampai ke kami sebagai `?`.
Apakah memang dikirim begitu, atau ada pengaturan di monitor atau jaringan yang perlu kami ikuti?

**10. Apakah nilai tensi (NIBP) diulang di setiap pesan?**
Kami melihat monitor mengirim hasil tensi **terakhir** di setiap pesan, dengan jam pengukuran yang
sama (misalnya kemarin jam 10.23) sampai ada pengukuran baru. Apakah ini normal? Ada tanda yang
membedakan pengukuran **baru** dari yang **diulang**?
*Kenapa penting:* kami tidak mau menampilkan tensi kemarin seolah-olah tensi sekarang.

**11. Bagaimana mengenali mode demo?**
Pada monitor uji kami semua angka tidak berubah: HR 80, napas 20, SpO₂ 94, T1 36,5, T2 36,7, TD 0,2.
Apakah ini mode demo? Bagaimana mengenalinya dari isi pesan (bukan dari layar)? Di lapangan, angka
yang tidak berubah akan tampak seperti pasien sungguhan.

### C. Identitas, jam, dan koneksi

**12. Bagaimana membedakan satu monitor dari monitor lain?**
Nama perangkat di pesan kosong, dan ID pesan selalu `CONTEC1-9999`. Kami memakai tulisan `CONTEC1`
itu sebagai ID monitor. Apakah itu nama yang bisa diubah di menu monitor (misalnya nomor tempat tidur
atau ID unik)? Apakah monitor mengirim nomor seri? Kami butuh pembeda yang tetap karena ada beberapa
monitor di beberapa kapal.

**13. Bisakah tanda zona waktu `+0800` diubah?**
Jam dikirim dengan `+0800`, padahal jam di layar benar WIB. Apakah itu tetap dari pabrik, atau bisa
diatur di menu? Sementara ini kami mengabaikan tanda itu di sisi kami.

**14. Bagaimana kalau koneksi terganggu?**
- Apakah monitor menunggu balasan (ACK) sebelum mengirim pesan berikutnya?
- Kalau balasan tidak datang atau koneksi putus, apakah pesan dikirim ulang? Dengan ID yang sama atau
  berbeda?
- Berapa lama monitor menunggu sebelum mencoba menyambung lagi? Kalau server menolak, apakah monitor
  terus mencoba tanpa henti?

**15. Berapa sering monitor mengirim, dan bisakah diatur?**
Buku manual menyebut pengaturan "Sending interval" dalam detik. Nilai berapa saja yang bisa dipilih,
dan apakah jumlah paket gelombang ikut berubah? Kami merencanakan 1 detik.

**16. Seberapa besar satu pesan paling besar?**
Satu pesan lengkap dengan 14 gelombang sekarang sekitar 6 sampai 7 KB. Berapa ukuran terbesar yang
mungkin kalau ada lebih banyak gelombang atau modul tambahan?

## Yang kami minta dikirimkan

1. Dokumen resmi protokol HL7 Contec untuk model dan firmware yang dipakai (termasuk tabel kode).
2. Satu contoh pesan lengkap yang benar dari monitor, termasuk baris gelombang. Boleh dari monitor
   tanpa pasien.
3. Kalau ada: penjelasan format gelombang (berapa titik per detik, dan cara angkanya disusun) dan cara mengatur
   tanda zona waktu.

## Untuk tim MEDSA: apa yang berubah setelah dijawab

| Jawaban | Tiket | Perubahan |
|---|---|---|
| 1, 2, 6 | MON-09 | Isi laju dan skala, hapus tulisan "BELUM TERKALIBRASI", sumbu waktu dan tinggi bisa dibaca |
| 3, 4, 5 | MON-10, MON-29 | Ganti `CHn` dengan nama lead di `CHANNELS` (frontend), tandai `confirmed`, rapikan kanal ABP |
| 7, 8, 9 | MON-11, MON-27 | Pemetaan dari dokumen resmi, normalisasi satuan, kode SpO₂ dan RR |
| 10, 11 | MON-25, MON-26 | Perlakuan tensi berulang dan deteksi mode demo |
| 12, 13, 14, 15, 16 | MON-18, MON-24 | ID monitor, jam, balasan (ACK) dan kirim ulang |

## Kontak

Pengirim: tim MEDSA (isi nama dan kontak sebelum dikirim).
Mohon dibalas per nomor pertanyaan. Kalau ada yang belum tersedia, cukup tulis "belum ada", supaya
kami tahu mana yang harus kami ukur sendiri dengan alat pembanding.
