# TECHNICAL.md — Medevac (MEDSA Kapal Pertamina)

Referensi teknis untuk pengembangan. Sumber: Rancangan Teknis MEDSA (29 Nov 2026), ERD 1–3, mockup 11 layar,
dan spec sprint 2 minggu. Aturan kerja ada di `CLAUDE.md`.

---

## 1. Arsitektur

Modular monolith: satu API FastAPI, satu worker outbox, satu PostgreSQL 16, satu SPA React.

```
[React SPA] --HTTPS/JSON--> [FastAPI API] --SQL--> [PostgreSQL 16]
                                  |                    ^
                                  +--> outbox_events --+--> [Worker] --> notifikasi, hitung SLA (nanti)
```

| Lapisan | Pilihan |
| --- | --- |
| Runtime | Python 3.12, `uv` |
| API | FastAPI + Pydantic v2 |
| ORM / migrasi | SQLAlchemy 2 (sync) + psycopg 3 + Alembic |
| Auth | PyJWT (RS256) + pwdlib[argon2] |
| Validasi form klinis | `jsonschema` (Draft 2020-12) |
| Worker | Proses Python, polling `outbox_events` dengan `FOR UPDATE SKIP LOCKED` |
| Test BE | pytest, testcontainers (PostgreSQL), httpx TestClient |
| FE | Vite + React + TypeScript, React Router |
| FE data | TanStack Query + `openapi-fetch` (client dari `openapi-typescript`) |
| FE form | React Hook Form + zod; `@rjsf/core` untuk form JSON Schema |
| FE UI | Tailwind v4, token warna dari mockup di `src/index.css` (shadcn/ui belum dipasang) |
| Test FE | Vitest + Testing Library (jsdom), Playwright (smoke alur utama, nanti) |
| FE lint | oxlint + `tsc -b --noEmit` |

Versi persis dikunci di `uv.lock` dan `package-lock.json`.

### Struktur backend

```
medevac-backend/app/
├── main.py              # create_app(): middleware, router, exception handler
├── api/v1/              # router + schema per modul (auth, cases, intake, clinical, master, rme, audit)
├── core/
│   ├── config.py        # Settings (pydantic-settings)
│   ├── db.py            # engine, SessionLocal, get_db, transaction()
│   ├── security.py      # jwt encode/verify, hash password
│   ├── request_id.py    # RequestIdMiddleware + request_id_ctx
│   ├── response.py      # ApiResponse[T], ok(), PageMeta
│   ├── errors.py        # AppError + exception handlers
│   └── logging.py       # log JSON berisi request_id
├── auth/                # service login/refresh/context, deps: current_principal, require_role, case_access
├── domain/              # state_machines.py, enum status
├── services/            # case_service, intake_service, clinical_service, assignment_service
├── repositories/        # query per agregat, menerapkan filter scope
├── models/              # ORM SQLAlchemy
└── worker/              # outbox dispatcher
```

### Struktur frontend

```
medevac-frontend/src/
├── api/                 # schema.d.ts (generated), client.ts (interceptor auth + unwrap amplop)
├── features/
│   ├── auth/            # login, pilih konteks, AuthProvider
│   ├── cases/           # antrean, detail, aksi
│   ├── intake/          # catat telepon, Lapor Cepat
│   └── clinical/        # assessment, vital, catatan dokter, instruksi
├── layouts/             # DesktopLayout (menu kiri), MobileLayout (ponsel), ResponsiveLayout (memilih menurut lebar layar, bukan peran)
├── components/ui/       # shadcn
└── lib/                 # format waktu, util
```

---

## 2. Response generik

Semua endpoint JSON (kecuali `/health`, `/.well-known/jwks.json`, unduhan file) membalas:

```json
{
  "success": true,
  "request_id": "0193a1f2-7c4e-7b21-9d3a-5e8f2c1b4a60",
  "data": {},
  "meta": null,
  "error": null
}
```

| Field | Tipe | Isi |
| --- | --- | --- |
| `success` | bool | `true` bila 2xx |
| `request_id` | string | Sama dengan header `X-Request-ID` |
| `data` | object/array/null | Payload; `null` bila error |
| `meta` | object/null | Pagination: `next_cursor`, `limit` |
| `error` | object/null | `code`, `message`, `details[]` (`field`, `message`) |

Contoh error:

```json
{
  "success": false,
  "request_id": "0193a1f2-8d10-7f02-a1b4-3c9e7d2f5b11",
  "data": null,
  "meta": null,
  "error": {
    "code": "CASE_ALREADY_CLAIMED",
    "message": "Kasus sudah diambil operator lain",
    "details": []
  }
}
```

### Implementasi

```python
# core/request_id.py
request_id_ctx: ContextVar[str] = ContextVar("request_id", default="-")

class RequestIdMiddleware:
    """Pure ASGI middleware: baca/buat X-Request-ID, simpan di contextvar, pasang di response header."""

# core/response.py
T = TypeVar("T")

class ErrorDetail(BaseModel):
    field: str | None = None
    message: str

class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[ErrorDetail] = []

class PageMeta(BaseModel):
    next_cursor: str | None = None
    limit: int

class ApiResponse(BaseModel, Generic[T]):
    success: bool = True
    request_id: str
    data: T | None = None
    meta: PageMeta | None = None
    error: ErrorBody | None = None

def ok(data: T, meta: PageMeta | None = None) -> ApiResponse[T]:
    return ApiResponse[T](request_id=request_id_ctx.get(), data=data, meta=meta)

# core/errors.py
class AppError(Exception):
    def __init__(self, status: int, code: str, message: str, details: list[ErrorDetail] | None = None): ...
```

Router:

```python
@router.get("/cases/{case_id}", response_model=ApiResponse[CaseOut])
def get_case(case_id: UUID, svc: CaseService = Depends()) -> ApiResponse[CaseOut]:
    return ok(svc.get(case_id))
```

### Aturan `request_id`

- Header `X-Request-ID` dari klien dipakai bila valid (UUID, ≤ 64 karakter); selain itu dibuat UUIDv7.
- Dikembalikan di header dan body, ditulis di setiap log, disimpan di `audit_events.request_id` dan `outbox_events.request_id`.
- FE mengirim `X-Request-ID` per request dan menampilkannya di toast error.

### Exception handler

| Sumber | HTTP | `error.code` |
| --- | --- | --- |
| `AppError` | sesuai | kode domain |
| `RequestValidationError` | 422 | `VALIDATION_ERROR` (details per field) |
| `HTTPException` 401 | 401 | `UNAUTHENTICATED` |
| `HTTPException` 404 route | 404 | `NOT_FOUND` |
| Exception lain | 500 | `INTERNAL_ERROR` (tanpa stack trace ke klien, stack di log) |

### Katalog kode error (tambah di sini bila membuat yang baru)

| Kode | HTTP | Arti |
| --- | --- | --- |
| `UNAUTHENTICATED` | 401 | Token tidak ada/kedaluwarsa/invalid |
| `INVALID_CREDENTIALS` | 401 | Username/password salah |
| `TOO_MANY_ATTEMPTS` | 429 | Rate limit login |
| `REFRESH_TOKEN_REUSED` | 401 | Refresh lama dipakai ulang; family dicabut |
| `CSRF_HEADER_REQUIRED` | 403 | Header `X-Requested-With` tidak ada pada `/auth/refresh` atau `/auth/logout` |
| `CONTEXT_REQUIRED` | 403 | User punya >1 cakupan dan belum memilih konteks |
| `FORBIDDEN_ROLE` | 403 | Role tidak berwenang |
| `FORBIDDEN_SCOPE` | 403 | Kapal di luar cakupan |
| `NOT_ASSIGNED` | 403 | Dokter tidak punya penugasan aktif |
| `NOT_FOUND` | 404 | Resource tidak ada atau tidak terlihat oleh user |
| `NOT_PIC` | 403 | Aksi hanya untuk PIC kasus (MARK_READY) |
| `CASE_ALREADY_CLAIMED` | 409 | Kasus sudah punya PIC |
| `CONFLICT` | 409 | Kode/registrasi master data sudah dipakai |
| `INTAKE_ALREADY_LINKED` | 409 | Laporan sudah ditautkan ke kasus |
| `INTAKE_CANCELLED` | 409 | Laporan sudah dibatalkan pelapor |
| `NOT_REPORTER` | 403 | Ubah/batal laporan hanya oleh pelapornya |
| `ACTIVE_DOCTOR_EXISTS` | 409 | Sudah ada dokter aktif |
| `DUPLICATE_REQUEST` | 409 | Idempotency key sudah dipakai dengan payload berbeda |
| `INVALID_TRANSITION` | 422 | Transisi state machine tidak sah |
| `REASON_REQUIRED` | 422 | Aksi wajib alasan |
| `CONSULTATION_ACTIVE` | 422 | MARK_READY ditolak, masih ada penugasan dokter aktif (flag SOP) |
| `MEDEVAC_RUNNING` | 422 | MARK_READY ditolak, medevac masih berjalan |
| `NOTE_INCOMPLETE` | 422 | Sign ditolak, completeness ≠ COMPLETE |
| `NOTE_LOCKED` | 422 | Catatan SIGNED tidak bisa diubah |
| `VALIDATION_ERROR` | 422 | Validasi input |
| `INTERNAL_ERROR` | 500 | Error tak terduga |

---

## 3. Autentikasi JWT

| Token | Format | Umur | Disimpan di |
| --- | --- | --- | --- |
| Access | JWT RS256 | 15 menit | Memori FE |
| Refresh | Opaque 256-bit | 7 hari, idle 12 jam | Cookie `httpOnly; Secure; SameSite=Strict; Path=/v1/auth` (DB: hash SHA-256) |

Claims access token: `iss`, `aud=medevac-api`, `sub`, `jti`, `iat`, `exp`, `ver` (token_version), `sid` (refresh `family_id` = sesi login), `ctx` (user_role_scope_id), `role` (hanya UI).
Header JWT berisi `kid`. Kunci publik di `/.well-known/jwks.json`. Rotasi kunci: kunci lama tetap diterima sampai token terakhirnya kedaluwarsa.

| Endpoint | Fungsi |
| --- | --- |
| `POST /v1/auth/login` | Verifikasi argon2, rate limit 5 gagal/menit per username+IP (dihitung dari `audit_events` `LOGIN_FAILED`), kembalikan access token + set cookie `medevac_refresh` + daftar konteks. Satu cakupan = konteks langsung terpilih |
| `POST /v1/auth/context` | Pilih role + kapal (FR-01), terbitkan access token baru; konteks disimpan di refresh token aktif sehingga ikut saat refresh |
| `POST /v1/auth/refresh` | Rotasi refresh dalam `family_id`; reuse → cabut family + audit. Wajib header `X-Requested-With` |
| `POST /v1/auth/logout` | Cabut family, hapus cookie. Wajib header `X-Requested-With` |
| `GET /v1/auth/me` | Profil, konteks aktif, menu |

Tabel: `refresh_tokens(id, user_id, family_id, token_hash, ctx_scope_id, expires_at, used_at, revoked_at, created_ip, user_agent, created_at)`.
`users.token_version` naik saat ganti password/nonaktif → semua sesi mati.

### Dependency otorisasi

1. `current_principal` — verifikasi JWT, load user aktif + scope dari `ctx`, cek `starts_at ≤ now < ends_at`.
2. `require_role(*roles)` — role dari baris scope.
3. `case_access(case_id, mode)` — kapal kasus dalam cakupan (`vessel_id NULL` = semua kapal); Dokter perlu `doctor_assignments` aktif untuk menulis.
4. Repository list/pencarian menerapkan filter scope yang sama.

### Alur FE

Saat start: panggil `/auth/refresh` diam-diam. Interceptor menangkap 401 → satu refresh (single-flight, request lain antre) → ulang request. Gagal → ke halaman login.
Layar 1 Alarm Center (`src/features/cases/`): `QueuePage` (antrean, filter, polling 10 detik), `QueueTable` (aksi baris), `CallForm` + `VesselSuggestion` (catat telepon), `CaseDetail` + `CaseActions` (panel kanan saat kasus dipilih, `?case=<id>` di URL; menggantikan form telepon). Saran kapal tidak pernah memilih otomatis. Panel tidak menampilkan isi klinis. Antrean memakai `useInfiniteQuery` + `unwrapPage()` (cursor dari `meta.next_cursor`); tombol "Muat lebih banyak", bukan infinite scroll otomatis (daftar dipolling dan tidak boleh melompat; tombol bisa difokuskan keyboard).

Implementasi: `src/api/client.ts` (middleware `openapi-fetch`, `unwrap()` melempar `ApiError` berisi `code` + `requestId`), `src/features/auth/AuthProvider.tsx`. Rute: `/login`, `/select-context`, `/` (layout desktop).

---

## 4. Role

| Role (kode) | Hak utama | Batas |
| --- | --- | --- |
| `SITE_MEDIC` | Lapor Cepat, assessment, vital, konfirmasi instruksi | Kapal penugasan |
| `ALARM_CENTER` | Intake, ambil kasus, tugaskan dokter, medevac, tutup kasus | Antrean kapal yang ditetapkan |
| `DOCTOR` | Konsultasi, catatan, sign, instruksi, rekomendasi medevac | Kasus penugasan; kehilangan akses tulis setelah dialihkan |
| `PJ_KLINIK` | Jadwal, kewenangan klinis, kelengkapan RME, merge identitas | Supervisi; pengesahan tetap atas nama penulis |
| `ADMIN` | Akun, role, kapal, perangkat, konfigurasi | Tidak bisa membaca isi RME |
| `VIEWER` | Status kasus, progres medevac, rekap SLA | Tanpa identitas pasien dan isi klinis |

---

## 5. Data model

PostgreSQL 16, PK UUID, semua waktu `timestamptz` UTC, tabel event append-only.

| Kelompok | Tabel |
| --- | --- |
| Akses | users, roles, user_role_scopes, refresh_tokens, doctor_profiles, duty_shifts |
| Master | vessels, vessel_contacts, devices, device_assignments, ref_codes, form_templates, referral_facilities (+contacts), asset_operators (+contacts), transport_assets |
| Kasus | intake_reports, cases, case_events, case_position_snapshots, doctor_assignments |
| Klinis | patients, patient_identifiers, encounters, observations, clinical_notes, clinical_instructions, instruction_acks |
| Perangkat | ingest_events, monitor_readings, vessel_positions |
| Medevac | medevac_requests, medevac_events, medevac_destinations, medevac_assets |
| SLA & shift | sla_rules, case_stage_metrics, sla_reviews, shift_handovers, shift_handover_items |
| Lintas | audit_events, outbox_events, attachments |

### Constraint wajib di DB

- `encounters.case_id` UNIQUE (satu kasus = satu pasien; dua korban = dua kasus via `related_case_id`).
- Partial unique: satu `doctor_assignments` aktif per kasus.
- Exclusion `tstzrange(installed_at, removed_at)` per device di `device_assignments`.
- Trigger: `clinical_notes` SIGNED tidak bisa UPDATE/DELETE; tabel event append-only.
- `intake_reports.idempotency_key` UNIQUE.
- `ingest_events.source_event_id` untuk dedup.
- `cases.case_no` dari sequence, format `MDS-YYYY-NNNNNN`.
- Hanya satu RS terpilih per medevac dan satu aset terpilih per leg (partial unique `is_selected`).

### Kolom standar

- Tabel event: `event_at`, `entered_at`, `time_source` (`SYSTEM` | `REPORTED` | `ESTIMATED`), `actor_id`.

### Kode status (DB/API bahasa Inggris, label UI bahasa Indonesia)

| Domain | Kode | Label dokumen |
| --- | --- | --- |
| `time_source` | `SYSTEM`, `REPORTED`, `ESTIMATED` | Sistem, Dilaporkan, Perkiraan |
| `cases.operational_status` | `NEW_REPORT`, `AWAITING_PIC`, `IN_PROGRESS`, `READY_TO_CLOSE`, `CLOSED` | Laporan masuk, Menunggu PIC, Dalam penanganan, Siap ditutup, Ditutup |
| `doctor_assignments.status` | `ASSIGNED`, `ACCEPTED`, `IN_CONSULTATION`, `COMPLETED`, `REASSIGNED`, `REJECTED` | Ditugaskan, Diterima, Konsultasi, Selesai, Dialihkan, Ditolak |
| `medevac_requests.status` | `RECOMMENDED`, `AWAITING_APPROVAL`, `DEFERRED`, `APPROVED`, `REJECTED`, `ASSET_CONFIRMED`, `PICKED_UP`, `ARRIVED_AT_HOSPITAL`, `HANDOVER_CONFIRMED` | Direkomendasikan, Menunggu persetujuan, Tertunda, Disetujui, Ditolak, Aset terkonfirmasi, Dijemput, Tiba di RS, Serah terima terkonfirmasi |
| `intake_reports.channel` | `QUICK_REPORT`, `PHONE`, `RADIO` | Lapor Cepat, Telepon, Radio |
| `intake_reports.condition` | `CRITICAL`, `NEEDS_DOCTOR`, `STABLE` | Gawat, Butuh dokter, Stabil |
| `intake_reports.incident_type` | `INJURY`, `ILLNESS`, `POISONING`, `OTHER` | Cedera, Sakit, Keracunan, Lainnya |
| `patient_identifiers.id_type` | `NIK`, `CREW_NO`, `PASSPORT`, `SEAMAN_BOOK` | NIK, Nomor kru, Paspor, Buku pelaut |
| `transport_assets.mode` | `HELICOPTER`, `BOAT`, `AMBULANCE` | Helikopter, Kapal/boat, Ambulans |
- `intake_reports`: `reported_at`, `received_at`, `entered_at`.
- `clinical_notes`: `status` (DRAFT/SIGNED), `completeness`, `validation_errors`, `form_template_id`, `addendum_to_id`, `addendum_reason`.
- `observations.source_type`: `MANUAL` | `DEVICE`.
- `audit_events`, `outbox_events`: `request_id`.

### Migrasi

`001_core` → `002_rujukan_formulir_satu_pasien` → `003_master_aset_evakuasi` → `004_medevac` (002/003 dikonversi dari SQL yang sudah diuji di PG16) → `005_case_queue_indexes`.

`005`: index `cases(created_at DESC, id DESC)` untuk urutan antrean + cursor, dan `intake_reports(case_id, reported_at)` parsial untuk `Case.reported_at`. Diukur di 50 ribu kasus sintetis (median 7 run `EXPLAIN ANALYZE`): `GET /v1/cases` halaman 1 138 → 0,45 ms; lewat API nyata 153 → 8 ms. Biaya tulis: insert kasus + laporan 12 → 18 µs/baris. Tanpa index kedua, setiap baris daftar memindai seluruh `intake_reports`.

Kolom hasil keputusan 2026-12-01 (ditulis langsung di 001/003, belum rilis): `users.phone`; `doctor_profiles.str_no` + `str_valid_until`, SIP per tempat praktik di `doctor_sips`; detail pasien (jabatan, perusahaan, kewarganegaraan, HP, alamat, kontak darurat); `patient_identifiers.id_type` ∈ `NIK`, `CREW_NO`, `PASSPORT`, `SEAMAN_BOOK`; `transport_assets.mode` ∈ `HELICOPTER`, `BOAT`, `AMBULANCE`; `attachments` (metadata + checksum, file di object storage); `case_position_snapshots` (append-only). `clinical_instructions.content` tetap teks bebas.
Seed sintetis lewat `python -m seed`: 5 kapal, 6 role, dokter utama + cadangan, 2 alat per kapal, RS, aset.

---

## 6. State machine

Semua transisi di `domain/state_machines.py`, dijalankan service dalam satu transaksi:
lock → baca kondisi → validasi → update status → event → audit → outbox → commit.

### Kasus (aksi oleh Alarm Center)

| Aksi | Syarat |
| --- | --- |
| `VERIFY_VESSEL` | `vessel_id` |
| `CLAIM` | Belum ada PIC; jika ada → 409 `CASE_ALREADY_CLAIMED` |
| `TAKEOVER` | Alasan; timer tidak diulang |
| `CHANGE_PRIORITY` | Prioritas baru (dari `ref_codes`) + alasan |
| `MARK_READY` | Hanya PIC; tidak ada medevac berjalan; konsultasi selesai (sementara, `TODO(SOP)`) |
| `CLOSE` | Alasan + keputusan tindak lanjut; catatan draft tidak menghalangi |
| `REOPEN`, `RESUME` | Alasan |

Implementasi D5: `domain/state_machines.py` (tabel transisi), `services/case_service.py` (lock `FOR UPDATE OF cases` → transisi → `case_events` → audit `CASE_<ACTION>` → outbox `case.<action>` → commit).
`POST /cases` membuka kasus dari laporan (`intake_report_id`), opsional `vessel_id` (= VERIFY_VESSEL) dan `claim` dalam transaksi yang sama.
`CaseOut.reported_at` (laporan pertama) dan `closed_at` (`event_at` `CLOSE` terbaru selama status `CLOSED`, selain itu `null`): durasi antrean = `(closed_at ?? sekarang) − reported_at`. Durasi berhenti saat `CLOSE` dan berjalan lagi setelah `REOPEN`; FE tidak menghitung dari status.
Kasus di luar cakupan atau dengan kapal belum terverifikasi (hanya terlihat cakupan semua kapal) → 404, bukan 403, agar keberadaannya tidak bocor.
Akses baca kasus: Alarm Center, Site Medic, PJ Klinik, Viewer (Viewer tanpa riwayat). **Dokter** membaca detail dan riwayat hanya untuk kasus yang pernah ditugaskan kepadanya (cakupannya penugasan, bukan kapal; kasus lain di kapal yang sama dibalas 404) dan tidak punya akses ke daftar antrean; aksi tulis hanya lewat penugasannya. Admin ditolak.
Idempotency intake: key sama + payload sama → 200 dengan laporan lama; payload beda → 409 `DUPLICATE_REQUEST`. Header wajib untuk `QUICK_REPORT`.

### Penugasan dokter

Satu dokter aktif per kasus. `ACCEPT`/`DECLINE` oleh dokter; `REASSIGN` oleh Alarm Center, wajib alasan + dokter pengganti, dalam satu transaksi; penugasan lama tetap tersimpan.

### Medevac (sprint berikutnya)

Persetujuan pejabat dicatat Alarm Center (dokter → 403). Ditolak wajib alasan + instruksi; tertunda wajib alasan, PIC, tenggat. `CONFIRM_ASSET` butuh titik jemput, aset leg 1, dan RS tujuan. `HANDOVER` wajib nama penerima + bukti.

### Instruksi dokter

Terikat ke catatan SIGNED. Perubahan lewat addendum → versi baru menggantikan versi lama (lama tetap tersimpan). Site Medic hanya melihat versi sah terakhir dan ack ulang setiap versi (`RECEIVED`, `EXECUTED` dicatat terpisah).

---

## 7. Kontrak API (sprint ini)

Prefix `/v1`. Aksi status lewat `POST …/actions` dengan body `{action, reason?, event_at?, time_source?, …}`.
List memakai cursor pagination (keyset) `?cursor=&limit=50` (maks 100). Repository mengambil `limit + 1` baris; `meta.next_cursor` hanya terisi bila ada halaman berikutnya (tidak ada halaman kosong di akhir). Tidak ada total baris (COUNT per request mahal); UI menulis "N kasus ditampilkan".

| Method & path | Role |
| --- | --- |
| `GET /vessels`, `GET /ref-codes`, `GET /doctors/on-duty` | Semua (sesuai scope) |
| `POST /intake-reports` (header `Idempotency-Key`) | Site Medic, Alarm Center |
| `GET /intake-reports?unlinked=true` (tanpa yang dibatalkan; `report_no`, `patient_hint`, `reporter`) | Alarm Center |
| `GET /intake-reports/mine`, `GET /intake-reports/{id}` | Pelapor (miliknya); Alarm Center (detail, sesuai scope) |
| `PUT /intake-reports/{id}`, `POST /intake-reports/{id}/cancel` (alasan wajib, soft) | Pelapor, selama belum bertaut kasus |
| `POST /cases`, `GET /cases`, `GET /cases/{id}`, `GET /cases/{id}/events` | Alarm Center / sesuai scope |
| `POST /cases/{id}/actions` | Alarm Center |
| `POST /cases/{id}/patient`, `GET /patients?q=` | Site Medic, PJ Klinik |
| `POST /encounters/{id}/observations`, `GET …` | Site Medic (tulis), Dokter (baca) |
| `POST /cases/{id}/doctor-assignments` | Alarm Center |
| `POST /doctor-assignments/{id}/actions` | Dokter, Alarm Center |
| `GET /form-templates?status=ACTIVE` | Dokter, Site Medic |
| `POST /encounters/{id}/notes`, `PATCH /notes/{id}` | Penulis |
| `POST /notes/{id}/sign`, `POST /notes/{id}/addenda` | Penulis |
| `POST /notes/{id}/instructions`, `GET /cases/{id}/instructions/current` | Dokter / Site Medic |
| `POST /instructions/{id}/acks` | Site Medic |
| `GET /rme/unsigned-notes` | PJ Klinik |
| `GET /audit-events` | Admin |

### Master data (`app/api/v1/master.py`, mockup `MasterData.html`)

| Resource | Endpoint | Baca | Tulis |
| --- | --- | --- | --- |
| RS rujukan | `GET/POST /referral-facilities`, `GET/PUT /referral-facilities/{id}`, `POST/DELETE /referral-facilities/{id}/contacts[/{contact_id}]` | Admin, Alarm Center | Admin |
| Kapal | `GET/POST /vessels`, `GET/PUT /vessels/{id}`, `POST/DELETE /vessels/{id}/contacts[/{contact_id}]`; `?phone=` saran kapal dari nomor | Semua role (sesuai cakupan) | Admin |
| Operator aset | `GET/POST /asset-operators`, `GET/PUT /asset-operators/{id}`, kontak sama seperti RS | Admin, Alarm Center | Admin |
| Aset evakuasi | `GET/POST /transport-assets`, `GET/PUT /transport-assets/{id}` | Admin, Alarm Center | Admin |
| Kode operasional | `GET/POST /ref-codes`, `PUT /ref-codes/{code_group}/{code}` | Semua role | Admin |

Aturan: `PUT` mengganti semua field yang bisa diubah (kode/registrasi tetap). Tidak ada `DELETE` master; nonaktifkan dengan `active=false` karena kasus lama merujuknya. Kontak dihapus secara soft delete. `?status=active|inactive|all` (default list operasional = `active`; selain itu hanya Admin). List master dikembalikan utuh (maks 500, kecil) dan dicari di browser, tanpa cursor. Setiap tulis = satu transaksi + `audit_events` berisi nama field yang berubah (bukan nilai). Kode unik ganda = 409 `CONFLICT`.

Belum dibuat (layar khusus, bukan form sederhana): pengguna dan cakupan role, jadwal dokter, perangkat dan penempatan, formulir klinis. Aturan SLA dan GPS menunggu keputusan SOP.

### Master data frontend (`src/features/master/`)

`MasterPage` (sub-menu + tabel + form), `ResourceForm`, `FieldControl`, `ContactList`, hook `api.ts`, dan satu `ResourceDef` per resource di `resources.tsx`. Menambah master baru = menambah satu `ResourceDef` (kolom, field, skema zod, adapter ke client ter-generate) dan satu entri di `RESOURCES`. Rute `/master/:slug` (`vessels`, `referral-facilities`, `asset-operators`, `transport-assets`, `ref-codes`); baris terpilih di `?item=<id>` (`new` = form tambah). Daftar master dimuat utuh dan dicari di browser. Endpoint BE: lihat bagian master data di `be/d7-master-data`.

### Pola layar CRUD (list + panel), wajib diikuti layar baru

Satu menu per fitur, bukan beberapa rute terpisah. Di browser: **tabel di kiri** (satu baris = satu record, kolom paling relevan dulu) + tombol "+ Tambah" di header tabel, **panel di kanan** untuk tambah maupun ubah (form yang sama, `row`/`report`/dll. `null` = tambah). Baris terpilih disimpan di query string (`?item=<id>`, `?case=<id>`, dst.) agar reload dan back/forward tetap membuka panel yang sama; `item=new` = form tambah. List pakai paging (cursor `limit=20` untuk data yang bisa banyak seperti Lapor Cepat; master data kecil dimuat utuh). Contoh yang sudah memakai pola ini: `features/master/` (`MasterPage` + `ResourceForm`), `features/cases/` (`QueuePage` + `CaseDetail`), `features/quick-report/` (`QuickReportPage` + `QuickReportForm`). Di ponsel (`useIsPhone`, layar sempit) tabel dan panel tidak cukup berdampingan: baris yang diklik mengganti seluruh layar daftar dengan form, bukan membuka panel di sebelahnya.

Konvensi: path plural kebab-case, field JSON snake_case, waktu ISO 8601 UTC, ID UUID.

---

## 8. Testing

| Level | Wajib mencakup |
| --- | --- |
| Unit | State machine (22 test existing + baru), validasi JSON Schema, util JWT (expired, aud salah, kid tak dikenal) |
| Integrasi (Postgres asli) | CLAIM paralel → satu sukses satu 409; trigger SIGNED; refresh reuse; idempotency intake |
| Otorisasi | Matriks role × endpoint: role salah, kapal di luar scope, dokter setelah REASSIGN, Admin baca RME → 403 |
| Kontrak | Semua response sesuai amplop `ApiResponse` dan `request_id` = header |
| E2E (Playwright) | Telepon masuk → kasus → vital → dokter → sign → instruksi → ack |

Test tidak boleh memakai SQLite; transaksi dan trigger hanya valid di PostgreSQL.

---

## 9. Konfigurasi (env)

Semua dibaca dari `medevac-backend/.env` (salin dari `.env.example`). Tidak ada default di kode; variabel kosong = gagal start.

| Variabel | Contoh | Keterangan |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql+psycopg://medevac:CHANGE_ME@localhost:5432/medevac` | PostgreSQL lokal; isi di `.env` |
| `JWT_PRIVATE_KEY_PATH` | `/run/secrets/jwt_private.pem` | Jangan di repo. Lokal: `.secrets/jwt_private.pem` (di-ignore git) |
| `JWT_KID` | `2026-11` | |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `medevac` / `medevac-api` | |
| `ACCESS_TOKEN_TTL_MIN` | `15` | |
| `REFRESH_TOKEN_TTL_DAYS` / `REFRESH_IDLE_HOURS` | `7` / `12` | |
| `CORS_ORIGINS` | `http://localhost:5173` | |
| `COOKIE_SECURE` | `true` (false hanya lokal) | |
| `MARK_READY_REQUIRES_CONSULTATION_DONE` | `true` | `TODO(SOP)`: guard MARK_READY sementara |
| `VITE_API_BASE_URL` | `http://localhost:8000/v1` | Frontend |

---

## 10. Non-fungsional

- Deploy lewat Docker Compose (`docker-compose.yml`, panduan `deploy/README.md`): `db` → `migrate` (sekali) → `api` → `web` (nginx). API berjalan non-root; `uvicorn --proxy-headers` agar IP klien asli (pembatas login) terbaca dari `X-Forwarded-For`.
- Log JSON dengan `request_id`, tanpa data pasien.
- Pembaruan layar: polling 5–10 detik (Tahap 1), SSE dari outbox sebelum pilot.
- Produksi khusus Pertamina: DB, lampiran, backup, akses admin terpisah; backup diuji restore (UAT 10).
- Lampiran (nanti) di object storage dengan checksum dan otorisasi sebelum unduh.

---

## 11. Keputusan terbuka (jangan dikarang)

| Pihak | Keputusan | Default sementara |
| --- | --- | --- |
| Tim operasi | Batas waktu respons dokter | Tanpa eskalasi otomatis; REASSIGN manual |
| Tim operasi | Syarat MARK_READY, siapa boleh REOPEN | Guard sementara + flag config |
| Tim operasi + Pertamina | Kode prioritas | `ref_codes` (Merah/Kuning/Hijau placeholder) |
| Tim operasi + Pertamina | Target SLA, aturan jeda, status DIBATALKAN medevac | Belum diimplementasi |
| PJ Klinik | Isian wajib form, mekanisme pengesahan/addendum | Satu template draft |
| PJ Klinik | Akses ringkasan rujukan | Belum diimplementasi |
| Vendor | Format HL7 Contec, protokol GPS | Belum diimplementasi |
| Pertamina | Akses peta untuk Viewer, retensi data | Peta nonaktif untuk Viewer |

### Penugasan dokter (`app/api/v1/assignments.py`, `services/assignment_service.py`)

`GET /doctors/on-duty` (Alarm Center, utama dulu lalu cadangan, hanya saran), `POST /cases/{id}/doctor-assignments` (Alarm Center; kasus harus ber-PIC dan `IN_PROGRESS`), `GET /cases/{id}/doctor-assignments`, `POST /doctor-assignments/{id}/actions` (dokter ybs: `ACCEPT`/`DECLINE`/`START_CONSULT`/`COMPLETE`; Alarm Center: `REASSIGN` dengan alasan + pengganti dalam satu transaksi), `GET /doctors/me/cases`. Satu dokter aktif per kasus dijaga index DB `uq_doctor_assignments_active` plus kunci baris kasus (selalu kasus dulu, baru penugasan). `DECLINE` mengembalikan kasus ke menunggu dokter, tanpa eskalasi otomatis (`TODO(SOP)`). `CaseOut.doctor` dimuat dengan satu query per halaman antrean. FE: kolom Dokter di antrean, `DoctorCard` di panel (Alarm Center), `/` untuk role Dokter = `MyCasesPage` ("Kasus saya").
