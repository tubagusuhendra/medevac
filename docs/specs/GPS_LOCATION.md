# Spec — GPS Location Site Medic dengan peta OpenStreetMap

Status: **DISETUJUI, diimplementasi di branch `feat/geo-location`** · Requirement induk: SM-29 (REQUIREMENTS §4.3), AC-13, HANDOFF §6.2 & §6.3 tab Assessment/Evacuation.
Lingkup: Site Medic `/site-medic` (isi lokasi) + tampilan baca di Alarm Center & Dokter. Peta armada (MAP-01) **di luar** spec ini.

## 1. Kondisi sekarang (sudah ada, tidak dibangun ulang)

| Bagian | Lokasi kode | Keadaan |
| --- | --- | --- |
| Penyimpanan | `cases.geo` JSONB, `GeoSection` di `app/api/v1/cases.py` | `site_name, facility_type, source, lat, lng, accuracy_m, measured_at`; validasi rentang lat/lng, `accuracy_m ≥ 0` |
| Ref codes | migrasi `010`: `SITE_FACILITY_TYPE`, `LOCATION_SOURCE` (`BROWSER_GPS, MOBILE_GPS, IP_LOCATION, MANUAL`) | dicek `_check_ref` di `case_service` |
| Form SM | `SiteMedicPage.tsx` bagian "GPS Location" | 7 field + tombol Ambil Lokasi (Geolocation API), Input Manual (hanya set source), Refresh (= Ambil Lokasi) |
| Baca AC/Dokter | `alarm-center/tabs.tsx` KvCard "GPS Location", kartu "Peta Lokasi Pasien" | kartu peta masih teks koordinat |

**Celah:** tidak ada peta, tidak ada pilih titik di peta, tidak ada validasi pasangan lat/lng, tidak ada status izin/akurasi, `Referrer-Policy` memblokir syarat tile OSM.

## 2. Keputusan teknis

| # | Keputusan | Alasan |
| --- | --- | --- |
| T1 | Tile: `https://tile.openstreetmap.org/{z}/{x}/{y}.png`, URL dari env `VITE_MAP_TILE_URL` (default URL ini) | Gratis; kebijakan OSMF minta URL tidak di-hardcode agar bisa pindah provider tanpa ubah kode |
| T2 | Library: **Leaflet 1.9.x** langsung (tanpa `react-leaflet`), dimuat lazy (`import()`) hanya saat kartu peta tampil | ~40 KB gz, satu dependency, cukup untuk 1 marker + klik/drag; MapLibre lebih berat dan butuh vector tiles |
| T3 | Tanpa geocoding (Nominatim) di tahap ini | Policy melarang autocomplete, maks 1 req/s per aplikasi, dan posisi kapal Pertamina bisa jadi data rahasia (lihat K2) |
| T4 | Tanpa IP geolocation | Butuh layanan pihak ketiga, akurasi tingkat kota tidak berguna di laut. Kode `IP_LOCATION` tetap di ref_codes, tidak diisi otomatis |
| T5 | Peta = alat bantu. **Koordinat + timestamp tetap sumber kebenaran**; form harus tetap bisa dipakai bila tile gagal dimuat (kapal tanpa internet/VSAT lambat) | Offline tile dilarang policy OSMF |
| T6 | Tanpa perubahan skema DB. Validasi tambahan di `GeoSection` (Pydantic) saja | `geo` sudah JSONB tervalidasi `extra=forbid` |

## 3. Requirement fungsional

ID baru `GEO-xx` (turunan SM-29). Bila disetujui, dipindah ke REQUIREMENTS §4.3.

### 3.1 Ambil lokasi (Site Medic)

| ID | Requirement | Prioritas |
| --- | --- | --- |
| GEO-01 | "Ambil Lokasi Saat Ini" memanggil `navigator.geolocation.getCurrentPosition` dengan `enableHighAccuracy: true`, `timeout: 15000`, `maximumAge: 0`. Isi `lat`/`lng` (6 desimal), `accuracy_m` (dibulatkan), `measured_at` = `pos.timestamp`, `source` = `MOBILE_GPS` bila `useIsPhone()` true, selain itu `BROWSER_GPS`. | Wajib |
| GEO-02 | Selama menunggu fix: tombol disabled + label "Mengambil lokasi…". | Wajib |
| GEO-03 | Pesan error per kode `GeolocationPositionError`: `PERMISSION_DENIED` → "Izin lokasi ditolak. Aktifkan izin lokasi di browser atau isi manual."; `POSITION_UNAVAILABLE` → "Lokasi tidak tersedia. Isi manual."; `TIMEOUT` → "Lokasi tidak didapat dalam 15 detik. Coba lagi atau isi manual." Browser tanpa API / bukan HTTPS → "Browser tidak mendukung lokasi." | Wajib |
| GEO-04 | Akurasi > 100 m (konstanta `LOW_ACCURACY_M`, `TODO(SOP)`) → peringatan kuning "Akurasi rendah (±N m)". Nilai tetap disimpan, tidak ditolak. | Wajib |
| GEO-05 | "Refresh" = ambil ulang fix (GEO-01); hanya aktif bila source terakhir GPS (`BROWSER_GPS`/`MOBILE_GPS`). | Wajib |
| GEO-06 | "Input Manual": set `source = MANUAL`, kosongkan `accuracy_m`, fokus ke field Latitude, `measured_at` default sekarang (bisa diubah). | Wajib |
| GEO-07 | Field lat/lng/accuracy/timestamp yang berasal dari GPS tetap bisa diedit; edit manual angka lat/lng mengubah source menjadi `MANUAL`. | Wajib |

### 3.2 Peta OSM

| ID | Requirement | Prioritas |
| --- | --- | --- |
| GEO-10 | Komponen `LocationMap` (satu file, `src/components/LocationMap.tsx`) menampilkan marker di `lat,lng` + lingkaran radius `accuracy_m` bila ada. Zoom awal 13; tanpa koordinat → peta tidak dirender, tampil teks "Koordinat belum tersedia." | Wajib |
| GEO-11 | Site Medic (editable): klik peta atau drag marker → set `lat`/`lng` (6 desimal), `source = MANUAL`, `accuracy_m` kosong, `measured_at` = sekarang. Read-only: marker tidak bisa digeser. | Wajib |
| GEO-12 | Atribusi "© OpenStreetMap contributors" (link ke `https://www.openstreetmap.org/copyright`) selalu terlihat di pojok kanan bawah, tidak tertutup UI. | Wajib (policy OSMF) |
| GEO-13 | Tile gagal dimuat → peta tetap menampilkan marker di latar abu-abu + teks "Peta tidak dapat dimuat (koneksi). Koordinat tetap tersimpan." Tidak memblokir simpan/submit. | Wajib |
| GEO-14 | Dipakai di: SM bagian GPS Location (tinggi 240 px), AC tab Assessment (di bawah KvCard GPS), AC tab Evacuation "Peta Lokasi Pasien" (ganti placeholder teks), Doctor tab yang menampilkan GPS (read-only). Bingkai ponsel: lebar penuh, tinggi 200 px. | Wajib |
| GEO-15 | Link "Buka di OpenStreetMap" (`https://www.openstreetmap.org/?mlat=..&mlon=..#map=15/..`, `target=_blank rel=noopener`). | Bagus |
| GEO-16 | Tidak ada prefetch/unduh area tile, tidak ada mode offline tile. | Wajib (policy OSMF) |

### 3.3 Validasi backend (`GeoSection`)

| ID | Requirement |
| --- | --- |
| GEO-20 | `lat` dan `lng` harus diisi berpasangan atau kosong keduanya → 422 `VALIDATION_ERROR` "Latitude dan longitude harus diisi bersama". |
| GEO-21 | `lat/lng` terisi → `source` dan `measured_at` wajib. |
| GEO-22 | `measured_at` tidak boleh > sekarang + 5 menit (toleransi jam perangkat, konstanta). |
| GEO-23 | `source` `BROWSER_GPS`/`MOBILE_GPS` tanpa `accuracy_m` diterima (beberapa perangkat tidak memberi), tidak error. |
| GEO-24 | Submit assessment tidak mewajibkan koordinat (hanya `site_name`, aturan sekarang tetap). `TODO(SOP)` bila tim operasi ingin koordinat wajib. |

Catatan PATCH merge per key: GEO-20/21 divalidasi pada **hasil merge** `geo`, bukan hanya payload, agar PATCH sebagian tidak meninggalkan pasangan tidak lengkap.

### 3.4 Akses dan privasi

| ID | Requirement |
| --- | --- |
| GEO-30 | Hak tulis `geo` tetap seperti sekarang: Site Medic, hanya saat editable. |
| GEO-31 | Viewer: `geo` sudah `null` (CLAUDE.md aturan 3) → peta tidak dirender. Tambah test bahwa Viewer tidak menerima koordinat. |
| GEO-32 | Koordinat tidak ditulis ke log aplikasi. Request tile mengirim koordinat tile (zoom/x/y) ke OSMF; ini diterima (lihat K2). |

### 3.5 Cek lokasi terhadap posisi kapal

| ID | Requirement |
| --- | --- |
| GEO-50 | `GET /cases/{id}` mengembalikan `geo_check` = jarak (haversine, km) antara koordinat `geo` dan snapshot posisi kapal terakhir (`case_position_snapshots`, termasuk input manual Alarm Center), `threshold_km`, `mismatch`, `source`. `null` bila salah satu posisi belum ada atau untuk Viewer. Dihitung saat dibaca, tidak disimpan. |
| GEO-51 | Ambang dari env `GEO_MISMATCH_KM` (default deploy `5`). |
| GEO-52 | Alarm Center (tab Assessment dan Evacuation): `mismatch` = banner kuning "Lokasi laporan berjarak N km dari posisi kapal terakhir"; sumber `IP_LOCATION`/`MANUAL` menambah "Sumber lokasi kurang andal (IP/manual); konfirmasi ke Site Medic." Hanya penanda, **tidak memblokir** aksi apa pun. |
| GEO-53 | Setelah P0.06 (`vessel_positions`), `latest_position()` mengisi snapshot dari alat kapal; GEO-50 otomatis memakai data itu. Kode sumber `VESSEL_GPS` ditambah saat itu (K4). |

Batasan sumber: browser tidak memberi tahu apakah fix berasal dari GPS, WiFi, atau IP. `MOBILE_GPS` vs `BROWSER_GPS` ditentukan dari ukuran layar (`useIsPhone`); kepercayaan fix dibaca dari `accuracy_m`. `source` adalah klaim klien; GEO-50 adalah cek silang dari server.

## 4. Non-fungsional

| ID | Requirement |
| --- | --- |
| GEO-40 | `medevac-frontend/nginx.conf`: `Referrer-Policy same-origin` → `strict-origin-when-cross-origin`. Policy OSMF mewajibkan `Referer` valid; `same-origin` mengosongkannya untuk tile. Hanya origin yang terkirim, bukan path (`?case=<id>` tidak bocor). |
| GEO-41 | Bila nanti CSP ditambahkan: `img-src 'self' data: https://tile.openstreetmap.org`. |
| GEO-42 | Geolocation hanya jalan di HTTPS (atau `localhost`). Deploy sudah di belakang reverse proxy HTTPS (`deploy/README.md`). |
| GEO-43 | Leaflet dimuat lazy; bundle awal tidak bertambah. CSS Leaflet diimpor di modul yang sama. |
| GEO-44 | Aksesibilitas: peta punya `role="region"` + `aria-label="Peta lokasi"`; semua fungsi peta punya alternatif keyboard lewat field lat/lng (peta tidak menjadi satu-satunya cara input). |

## 5. Uji (definisi selesai)

Backend (`pytest`):
- PATCH `geo` dengan lat tanpa lng → 422; merge PATCH sebagian yang melengkapi pasangan → 200.
- `measured_at` 1 jam di masa depan → 422.
- Viewer GET detail → `geo` null (GEO-31).

Frontend (`vitest`, mock `navigator.geolocation`):
- Sukses → field terisi, source `BROWSER_GPS` (desktop) / `MOBILE_GPS` (`useIsPhone` true).
- `PERMISSION_DENIED` dan `TIMEOUT` → toast sesuai GEO-03.
- Akurasi 500 m → peringatan GEO-04.
- `LocationMap` di-mock (Leaflet tidak jalan di jsdom); test hanya bahwa klik peta memanggil `onPick` dan form menjadi `MANUAL`.

Manual (HP nyata via HTTPS): izin lokasi, tile tampil, atribusi terlihat, drag marker.

## 6. Keputusan terbuka (jangan dikarang)

| # | Pertanyaan | Default sementara |
| --- | --- | --- |
| K1 | Tile publik OSMF tanpa SLA dan bisa diblokir tanpa pemberitahuan. Untuk produksi Pertamina: tetap OSMF, provider berbayar, atau self-host tile? | **Diputuskan: tetap OSMF.** URL via `VITE_MAP_TILE_URL` agar bisa diganti |
| K2 | Apakah posisi kapal/site boleh terlihat pihak ketiga (OSMF menerima koordinat tile + IP)? Perlu persetujuan keamanan informasi Pertamina. | **Diputuskan: diterima sementara** |
| K3 | Ambang akurasi rendah (GEO-04). | **Diputuskan: 100 m** (`LOW_ACCURACY_M`) |
| K4 | Sumber "GPS kapal" (urutan pertama SM-29) belum ada sampai ingest `vessel_positions` (P0.06). Tambah kode `VESSEL_GPS` saat itu. | Di luar spec ini |
| K5 | Reverse geocoding untuk saran Nama Lokasi. | Tidak dibuat (T3) |

## 7. Rencana kerja

Satu branch `feat/geo-location` (BE + FE sekaligus, keputusan tim agar mudah diuji dan di-deploy):
- BE: `_check_geo` di `case_service.update_case` (GEO-20..22, dicek pada hasil merge) + test di `tests/api/test_case_flow.py`. Tanpa migrasi, tanpa perubahan schema API (tidak perlu `make gen-client`).
- FE: `leaflet` + `@types/leaflet`, `src/components/LocationMap.tsx` (lazy chunk), `locate()` di `SiteMedicPage.tsx`, peta di AC (Assessment + Evacuation) dan Doctor (Patient Summary), `nginx.conf` Referrer-Policy, `VITE_MAP_TILE_URL` di `.env.example`.

Referensi kebijakan: https://operations.osmfoundation.org/policies/tiles/ · https://operations.osmfoundation.org/policies/nominatim/
