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
| ORM / migrasi | SQLAlchemy 2 (sync) + psycopg 3 + Alembic dan Hindari query N+1 |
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

Deploy: Caddy (TLS, host) → nginx container (SPA + proxy `/v1`, header keamanan) → API → PostgreSQL + MinIO (lampiran).
Semua lingkungan yang dipakai Site Medic wajib HTTPS (Geolocation API). Diagram dan per-lingkungan: `deploy/README.md` §Arsitektur.
Data perangkat (Contec HL7): stack terpisah `medsa-ingest` (gateway MLLP tanpa DB → `POST /v1/ingest/monitor` → `ingest_events` + `monitor_readings`). Spec: `docs/specs/GATEWAY_CONTEC.md`; ringkasan di §Gateway Contec; deploy: `deploy/ingest/README.md`.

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
| `meta` | object/null | Pagination: `next_cursor`, `limit`; halaman pertama (tanpa `cursor`) juga `total` (baris sesuai filter) dan, bila list punya grup/chip, `counts` (jumlah per grup, mis. My cases `all/editable/pending/locked`). Tidak ada endpoint `/counts` terpisah |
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
| `CASE_ALREADY_CLAIMED` | 409 | Kasus sudah punya PIC |
| `CONFLICT` | 409 | Kode/registrasi master data sudah dipakai |
| `INTAKE_ALREADY_LINKED` | 409 | Laporan sudah ditautkan ke kasus |
| `INTAKE_CANCELLED` | 409 | Laporan sudah dibatalkan pelapor |
| `NOT_REPORTER` | 403 | Ubah/batal laporan hanya oleh pelapornya |
| `ACTIVE_DOCTOR_EXISTS` | 409 | Sudah ada dokter aktif |
| `DUPLICATE_REQUEST` | 409 | Idempotency key sudah dipakai dengan payload berbeda |
| `INVALID_TRANSITION` | 422 | Transisi state machine tidak sah |
| `REASON_REQUIRED` | 422 | Aksi wajib alasan |
| `CASE_LOCKED` | 422 | Bagian form/kasus tidak boleh diubah pada status ini (draft terkirim, belum claim, Closed, keputusan klinis terkirim) |
| `DOCTOR_REQUIRED` | 422 | ESCALATE tanpa dokter (field Assigned Doctor kosong) |
| `NOTE_INCOMPLETE` | 422 | Sign ditolak, completeness ≠ COMPLETE |
| `NOTE_LOCKED` | 422 | Catatan SIGNED tidak bisa diubah |
| `VALIDATION_ERROR` | 422 | Validasi input |
| `MONITOR_SESSION_REQUIRED` | 422 | Mulai rekam tanpa sesi monitor aktif (Site Medic belum konfirmasi) |
| `DURATION_OUT_OF_RANGE` | 422 | Durasi rekam di luar `VITAL_RECORDING_MIN/MAX_MINUTES` |
| `RECORDING_ACTIVE` | 409 | Pasien sudah punya perekaman berjalan |
| `MONITOR_SESSION_ACTIVE` | 409 | Monitor atau pasien sudah punya sesi monitor aktif |
| `DEVICE_UNKNOWN` | 422 | Ingest: monitor tidak terdaftar atau tidak terpasang di kapal pada waktu ukur |
| `IMPORT_INVALID_FILE` | 422 | Impor master: bukan .xlsx, makro, rumus, kolom tak dikenal, terlalu besar |
| `IMPORT_WRONG_MENU` | 422 | File impor dari menu lain (`_manifest.menu`) |
| `IMPORT_SCHEMA_VERSION` | 422 | Versi template tidak didukung |
| `IMPORT_HAS_ERRORS` | 422 | Terapkan impor yang pratinjaunya masih error |
| `IMPORT_EXPIRED` | 422 | Pratinjau impor lewat 30 menit |
| `IMPORT_CONFLICT` | 409 | Master berubah sejak validasi impor |
| `PASSWORD_CHANGE_REQUIRED` | 403 | Akun impor belum mengganti password awal |
| `PASSWORD_REUSED` | 422 | Password baru = password lama atau password awal impor |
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
| `cases.operational_status` | `NEW`, `ASSIGNED`, `PENDING_INFORMATION`, `ESCALATED`, `IN_PROGRESS`, `RESOLVED`, `CLOSED` | New, Assigned, Pending Information, Escalated, In Progress, Resolved, Closed (label web). `NEW` + `info_returned_at` = "Info Returned" |
| `cases.workflow` | `ASSESSMENT`, `ALARM_REVIEW`, `CLINICAL_DECISION`, `EVACUATION`, `HOSPITAL_HANDOVER`, `CLOSED` | Assessment Masuk, Alarm Center Review, Clinical Decision, Evacuation Coordination, Hospital Handover, Closed |
| `cases.priority_code` / `severity_code` | `P1`–`P4` / `CRITICAL`, `OBSERVATION`, `STABLE` | P1 Critical … P4 Low / Kritis, Observasi, Stabil |
| `cases.evacuation_status` | `NOT_STARTED`, `AWAITING_CLINICAL_DECISION`, `REQUESTED`, `ASSET_ASSIGNED`, `EN_ROUTE`, `PATIENT_PICKED_UP`, `ARRIVED_AT_HOSPITAL`, `HANDOVER_COMPLETED` | Belum Dimulai … Serah Terima Selesai |
| `case_work_logs.entry_type` | `ASSESSMENT_UPDATE`, `ALARM_CENTER_REVIEW`, `ESCALATION`, `CLINICAL_DECISION`, `EVACUATION_COORDINATION`, `HOSPITAL_HANDOVER`, `CLOSURE` | label web Medical Work Log |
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

`001_core` → `002_rujukan_formulir_satu_pasien` → `003_master_aset_evakuasi` → `004_medevac` (002/003 dikonversi dari SQL yang sudah diuji di PG16) → `005_case_queue_indexes` → … → `010_case_web_flow` (status/workflow web, bagian form JSONB, `case_work_logs`, ref_codes web).

`005`: index `cases(created_at DESC, id DESC)` untuk urutan antrean + cursor, dan `intake_reports(case_id, reported_at)` parsial untuk `Case.reported_at`. Diukur di 50 ribu kasus sintetis (median 7 run `EXPLAIN ANALYZE`): `GET /v1/cases` halaman 1 138 → 0,45 ms; lewat API nyata 153 → 8 ms. Biaya tulis: insert kasus + laporan 12 → 18 µs/baris. Tanpa index kedua, setiap baris daftar memindai seluruh `intake_reports`.

Kolom hasil keputusan 2026-12-01 (ditulis langsung di 001/003, belum rilis): `users.phone`; `doctor_profiles.str_no` + `str_valid_until`, SIP per tempat praktik di `doctor_sips`; detail pasien (jabatan, perusahaan, kewarganegaraan, HP, alamat, kontak darurat); `patient_identifiers.id_type` ∈ `NIK`, `CREW_NO`, `PASSPORT`, `SEAMAN_BOOK`; `transport_assets.mode` ∈ `HELICOPTER`, `BOAT`, `AMBULANCE`; `attachments` (metadata + checksum, file di object storage); `case_position_snapshots` (append-only). `clinical_instructions.content` tetap teks bebas.
Seed sintetis lewat `python -m seed`: 5 kapal, 6 role, dokter utama + cadangan, 2 alat per kapal, RS, aset.

---

## 6. State machine

Semua transisi di `domain/state_machines.py`, dijalankan service dalam satu transaksi:
lock → baca kondisi → validasi → update status → event → audit → outbox → commit.

### Kasus (alur web, HANDOFF_FRONTEND §5; migrasi `010`)

Tabel transisi di `domain/state_machines.py` (`CASE_TRANSITIONS`, `workflow_of` = `Ma()` prototipe). Semua aksi lewat `POST /cases/{id}/actions`; service: lock `FOR UPDATE OF cases` → transisi → `case_events` (Timeline) → `case_work_logs` → audit → outbox → commit.

| Aksi | Role | Dari → ke | Syarat / efek |
| `SUBMIT_ASSESSMENT` | Site Medic | `NEW` (draft) / `PENDING_INFORMATION` → `NEW` | Nama karyawan + nama lokasi; dari Pending → `info_returned_at`, audit `RESUBMIT_ASSESSMENT` |
| `CLAIM` | Alarm Center | `NEW` → `ASSIGNED` | PIC lain → 409 `CASE_ALREADY_CLAIMED`; PIC sama boleh (ack info return) |
| `RESOLVE` | Alarm Center | `ASSIGNED`/`IN_PROGRESS`/`ESCALATED` → `RESOLVED` | |
| `REQUEST_INFO` | Alarm Center | `ASSIGNED`/`IN_PROGRESS` → `PENDING_INFORMATION` | Site Medic bisa edit lagi |
| `ESCALATE` | Alarm Center | `ASSIGNED`/`IN_PROGRESS` → `ESCALATED` | `doctor_id` atau `review.assigned_doctor_id` wajib (`DOCTOR_REQUIRED`); membuat `doctor_assignments` di transaksi yang sama; evakuasi `NOT_STARTED` → `AWAITING_CLINICAL_DECISION` |
| `PROCEED_EVACUATION` | Alarm Center | `ASSIGNED`/`IN_PROGRESS` → `IN_PROGRESS` | evakuasi awal → `REQUESTED` |
| `SUBMIT_CLINICAL` | Dokter aktif | `ESCALATED` → `IN_PROGRESS` | sekali; ada rekomendasi evakuasi → `REQUESTED`; trigger DB mengunci `clinical` |
| `UPDATE_EVACUATION` | Alarm Center | status tetap | `PATIENT_PICKED_UP`/`ARRIVED_AT_HOSPITAL` saat `IN_PROGRESS` → workflow Hospital Handover |
| `CONFIRM_HANDOVER` | Alarm Center | `IN_PROGRESS` → `RESOLVED` | evakuasi `HANDOVER_COMPLETED` |
| `CLOSE` | Alarm Center | `RESOLVED` → `CLOSED` | `reason` = Closure Notes wajib (`TODO(SOP)`) |
| `VERIFY_VESSEL`, `TAKEOVER`, `REOPEN` | Alarm Center | — | API saja, tidak ada di UI (HANDOFF §9); TAKEOVER/REOPEN wajib alasan |

Bagian form (`patient`, `vital`, `geo`, `field_situation`, `review`, `clinical`, `evacuation`) disimpan JSONB di `cases`, divalidasi schema Pydantic (`extra=forbid`), disimpan lewat `PATCH /cases/{id}` (merge per key). Pemilik: Site Medic = assessment (hanya saat editable), Alarm Center = review/evakuasi (setelah claim, sebelum Closed; review menyinkronkan classification/priority/severity), Dokter aktif = clinical (sampai submit).
**Alarm Center membuat kasus Site Medic (ACS-01..04):** `POST /cases/drafts` menerima `SITE_MEDIC` dan `ALARM_CENTER`. `ALARM_CENTER` hanya bila `user_role_scopes` aktif akun yang sama berisi `SITE_MEDIC` (cek di DB, bukan klaim JWT), body opsional `vessel_id` (dalam cakupan scope aktif; scope semua kapal wajib mengirimnya). `source` = peran pembuat. Bagian assessment + `classification_code` boleh diubah oleh pembuat draf berperan Alarm Center selama `submitted_at` NULL atau status `PENDING_INFORMATION`; `SUBMIT_ASSESSMENT` oleh peran itu langsung `ASSIGNED` + PIC = pembuat (satu transaksi: submit, claim, event, audit). Kasus orang lain: tetap hanya `review`/`evacuation`.
Draft Site Medic (`POST /cases/drafts`, `submitted_at` NULL) hanya terlihat pembuatnya; `DELETE /cases/{id}` = soft delete draft yang belum pernah dikirim (`TODO(SOP)`). Viewer: `patient_name`/bagian form `null`, pencarian hanya nomor kasus.
`geo` dicek pada hasil merge (`_check_geo`): lat/lng berpasangan, koordinat wajib `source` + `measured_at`, `measured_at` maks. 5 menit di depan. Peta memakai tile OpenStreetMap (Leaflet, lazy chunk, URL `VITE_MAP_TILE_URL`); nginx `Referrer-Policy strict-origin-when-cross-origin` wajib untuk kebijakan tile OSMF. `CaseDetailOut.geo_check` = jarak `geo` ke snapshot posisi kapal terakhir vs `GEO_MISMATCH_KM` (penanda, bukan blokir). Detail: `docs/specs/GPS_LOCATION.md`.
Kasus lama (status RT) dipetakan di migrasi 010: `NEW_REPORT`/`AWAITING_PIC` → `NEW`, `IN_PROGRESS` → `ASSIGNED`, `READY_TO_CLOSE` → `RESOLVED`; prioritas `RED/YELLOW/GREEN` → `P1/P2/P3`.

`CaseOut.reported_at` (laporan pertama) dan `closed_at` (`event_at` `CLOSE` terbaru selama status `CLOSED`, selain itu `null`): durasi antrean = `(closed_at ?? sekarang) − reported_at`. Durasi berhenti saat `CLOSE` dan berjalan lagi setelah `REOPEN`; FE tidak menghitung dari status.
`POST /cases` (Alarm Center dari laporan masuk) langsung masuk antrean (`submitted_at` terisi). Kasus di luar cakupan atau dengan kapal belum terverifikasi (hanya terlihat cakupan semua kapal) → 404, bukan 403, agar keberadaannya tidak bocor.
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
| `POST /cases/drafts`, `DELETE /cases/{id}` (draft belum dikirim) | Site Medic |
| `PATCH /cases/{id}` (bagian form sesuai role) | Site Medic, Alarm Center, Dokter aktif |
| `POST /cases/{id}/actions` | Per aksi (§6): Site Medic `SUBMIT_ASSESSMENT`, Dokter `SUBMIT_CLINICAL`, lainnya Alarm Center |
| `GET/POST /cases/{id}/work-logs` | Baca: AC, SM, PJ, Dokter; tulis: AC, SM, Dokter aktif |
| `GET /cases/{id}/audit` | Alarm Center, PJ Klinik |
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

### Admin: pengguna, jadwal dokter, perangkat (`app/api/v1/admin.py`, ADM-04/05/06)

| Resource | Endpoint | Baca/Tulis |
| --- | --- | --- |
| User | `GET/POST /users`, `PUT /users/{id}`, `POST /users/{id}/password`, `POST /users/{id}/scopes`, `PUT /users/{id}/scopes/{scope_id}` (ubah), `DELETE /users/{id}/scopes/{scope_id}` (hapus) | Admin |
| Jadwal dokter | `GET/POST /duty-shifts` (`?include_past=`), `PUT/DELETE /duty-shifts/{id}` | Admin |
| Perangkat | `GET/POST /devices`, `PUT /devices/{id}` (model saja), `POST /devices/{id}/placement` | Admin |

Aturan:
- Cakupan = satu baris `user_role_scopes` (role + kapal, NULL = semua kapal, periode). Tidak boleh tumpang tindih untuk user + role + kapal yang sama (exclusion constraint, migrasi `011`, 409 `SCOPE_OVERLAP`). Site Medic wajib kapal. Role DOCTOR otomatis membuat `doctor_profiles`.
- Ubah User Role (`PUT …/scopes/{id}`) = satu transaksi: akses lama berhenti sekarang, akses baru mulai; input divalidasi dulu sehingga gagal = tidak ada yang berubah.
- Hapus User Role yang sedang berlaku = `ends_at = now()` (baris tetap, sesi dan audit merujuknya); cakupan yang belum mulai dihapus. Admin tidak bisa mencabut ADMIN terakhirnya sendiri atau menonaktifkan akunnya sendiri (422 `SELF_LOCKOUT`).
- Nonaktifkan akun dan reset password menaikkan `token_version` dan mencabut semua refresh token. Password tidak pernah ada di log, audit, atau pesan validasi.
- Jadwal yang sudah mulai tidak bisa dihapus (catatan siapa jaga); yang sudah berakhir tidak bisa diubah.
- Penempatan perangkat: pindah = tutup penempatan lama di waktu `at` + buka yang baru; tidak boleh tumpang tindih (exclusion constraint `001`).

Belum dibuat: formulir klinis (alur persetujuan PJ Klinik), aturan SLA dan GPS (menunggu keputusan SOP), daftar sesi aktif per pengguna.

### Export / import master (`app/api/v1/data_transfer.py`, `services/data_transfer.py`, P1.14)

Spec: `docs/specs/DATA_EXPORT_IMPORT.md`. Admin saja. `{menu}` = slug layar: `ref-codes`, `vessels`,
`referral-facilities`, `asset-operators`, `transport-assets`, `devices`, `users`, `duty-shifts`,
`gateway-vessels` (kapal + monitor gateway), `measure-codes`.
`GET /v1/admin/data/{menu}/export|template` (.xlsx), `POST .../imports` (multipart, pratinjau + `import_id`),
`POST .../imports/{id}/apply`, `GET .../history`. Validasi = simpan sungguhan di savepoint lalu rollback
(aturan dan constraint sama persis dengan terapkan). Pratinjau di tabel `data_imports` (migrasi `022`),
dihapus setelah terapkan/kedaluwarsa. Ganti password sendiri: `POST /v1/auth/password`; `users.must_change_password`
(migrasi `021`). Env: `IMPORT_DEFAULT_PASSWORD` (wajib, min. 12), opsional `IMPORT_MAX_BYTES`, `IMPORT_MAX_ROWS`.

### Export laporan (`app/api/v1/reports.py`, `services/report_export.py`, P1.16)

Spec: `docs/specs/DATA_EXPORT_IMPORT.md` §6 (RX-01..08). `GET /v1/reports/export/{report}` dengan `report` =
`summary`, `cases`, `evacuations`, `referrals` dan query yang sama dengan tabel (`vessel_id`, `since`, `until`,
`priority_code` hanya `cases`, `q`). Isi = semua baris filter (query dan redaksi sama dengan tabel JSON), sheet
`_filter`, label UI, waktu WIB sebagai tanggal Excel, sel teks berawalan `=`/`+`/`-`/`@` tidak jadi formula.
Viewer: kolom identitas tidak ada di file. Audit `EXPORT_REPORT` dicatat backend (filter, `search` ya/tidak tanpa
teks cari, jumlah baris, SHA-256). Di atas `REPORT_EXPORT_MAX_ROWS` (opsional, default 50.000) → 422
`EXPORT_TOO_LARGE`. PDF/Print tetap `window.print()` + `POST /v1/reports/export`.
shortcut: file dibangun di memori (openpyxl biasa) — cukup untuk 50.000 baris; pakai `write_only` bila batas dinaikkan.

### Lampiran kasus (`app/api/v1/attachments.py`, P1.02)

`GET/POST /cases/{id}/attachments`, `GET /cases/{id}/attachments/{att_id}/content` (file, bukan amplop), `DELETE /cases/{id}/attachments/{att_id}` (soft delete). File di MinIO/S3 (bucket privat, config `S3_*`), metadata + SHA-256 di `attachments` (migrasi `012`: `category`, `caption`, `event_at`). Jenis file dari isi (magic bytes). Admin dan Viewer tidak bisa membaca lampiran. Unggah = satu transaksi (baris + `case_events` + work log + audit + outbox); gagal di DB = objek dihapus. Unduhan diaudit. Panduan setup dan aturan lengkap: `docs/HOWTO_ATTACHMENTS.md`.

### Perekaman vital (`app/api/v1/vital_recordings.py`, `docs/specs/VITAL_RECORDING.md`)

Migrasi `013`: `monitor_sessions`, `vital_recordings`, `observations.recording_id` + `bucket_start`, user nonaktif `system` (`SYSTEM_USER_ID`, aktor event sistem, disembunyikan dari daftar user Admin). `encounters` + `patients` (sementara, nama dari `cases.patient`) dibuat saat sesi monitor pertama; path API berbasis kasus.

| Method & path | Role |
| --- | --- |
| `GET /cases/{id}/vital-panel` (sesi aktif, perekaman, monitor di kapal, config) | Alarm Center, Site Medic, PJ Klinik, Dokter (pernah ditugaskan) |
| `POST /cases/{id}/monitor-sessions`, `POST /monitor-sessions/{id}/end` | Site Medic |
| `POST /cases/{id}/vital-recordings`, `POST /vital-recordings/{id}/stop` (alasan wajib) | Alarm Center (cakupan kapal, kapan saja); Dokter hanya `ACCEPTED`/`IN_CONSULTATION` |

Status `RUNNING` → `COMPLETED` (sistem, `planned_end_at`) / `STOPPED` (user + alasan, atau `AUTO_STOP` saat sesi diakhiri). Penutupan otomatis sementara dijalankan saat panel dibaca atau aksi rekam (`close_expired`), sampai job perekaman (VR-06) ada. Satu `RUNNING` per pasien dan per sesi monitor dijaga index unik parsial; dua klik Mulai bersamaan = satu 201, satu 409.

### Gateway Contec (`medevac-gateway/`, `app/api/v1/gateway.py`, `docs/specs/GATEWAY_CONTEC.md`)

Gateway (project terpisah, tanpa DB, hanya `pydantic-settings`) menerima MLLP di `INGEST_MLLP_PORT`, memeriksa IP pengirim → kapal (`gateway_vessel_ips`), MSH-4 → monitor (`gateway_devices` + `devices.external_id`), kecocokan kapal, dan batas frekuensi; membalas `AA`/`AE`/`AR` dengan alasan; menyimpan pesan di SQLite (volume `/data`) **sebelum** `AA`; lalu mengubah OBX ke JSON (`measure_code_map`, waktu lokal kapal → UTC) dan mengirim `POST /v1/ingest/monitor` (Bearer token = key gateway yang sama) dengan backoff. Registry diambil dari `GET /v1/ingest/registry` tiap `INGEST_REGISTRY_REFRESH_SEC` dan disalin ke volume.

API (`gateway_service.ingest`): dedup `(device_id, source_event_id)` → `duplicate: true`; penempatan alat pada **waktu ukur** harus di kapal pengirim (`DEVICE_VESSEL_MISMATCH`); simpan `ingest_events` + `monitor_readings` (`ingest_event_id`); balas sesi monitor aktif.

Penyimpangan dari spec (disepakati 11 Des): kode status Inggris (`ACTIVE`/`INACTIVE`, `RECEIVED`, `UNKNOWN_DEVICE`); `BP_SYS`/`BP_DIA` dipertahankan (spec `NIBP_*`); zona waktu dan kapal saat ini dari `vessels`/`device_assignments`, bukan salinan; dedup per monitor; path tetap berbasis kasus; HTTP di network internal satu server. Admin (`/gateway`, `app/api/v1/gateway_admin.py`): IP publik kapal (satu IP satu kapal, bukan IP privat), monitor yang boleh mengirim + batas per menit, pemetaan kode Contec → `ref_codes MEASURE`, dan Tinjauan data perangkat (kiriman diterima: jumlah nilai, kode tak dikenal, selisih jam; penolakan `UNKNOWN_DEVICE`/`DEVICE_IP_MISMATCH` dari `POST /v1/ingest/rejections`, tanpa nilai vital). Semua perubahan diaudit. Assessment (`GET /cases/{id}/monitor-feed`, `POST /cases/{id}/import-monitor`, komponen `MonitorVitals`): keadaan `NO_DATA` / `UNLINKED` (pratinjau abu-abu, **hanya Site Medic**) / `LINKED` / `STALE` (> `MONITOR_STALE_AFTER_SECONDS`, default 300). "Simpan vital ke assessment" (Site Medic) menyalin nilai terbaru per parameter yang diukur sejak konfirmasi sesi (detik dibulatkan ke bawah: HL7 TS tanpa milidetik) ke `observations` (`source_type = DEVICE`, `monitor_reading_id`, `entered_by` = Site Medic), event `VITALS_IMPORTED`; unique parsial `(encounter_id, monitor_reading_id) WHERE recording_id IS NULL` mencegah simpan ganda (AS-03). Alarm Center dan dokter melihat nilai sesi terkonfirmasi langsung ("belum tersimpan"), tanpa tombol simpan. Pembaruan layar: SSE `GET /cases/{id}/vitals/stream` (akses sama dengan baca vital). Trigger `notify_vitals()` (migrasi `015`) mengirim `NOTIFY vitals` berisi id saja (`d:<device>` untuk `monitor_readings`, `c:<case>` untuk `observations`/`monitor_sessions`/`vital_recordings`) saat commit; endpoint `LISTEN` lalu mengirim event `vitals` (maks 1/detik, tanpa isi data; layar memuat ulang lewat endpoint biasa yang diaudit), keepalive tiap 15 detik, stream ditutup server tiap 5 menit agar token dan akses dicek ulang. Frontend (`useVitalsStream`, satu stream per kasus lewat client ter-generate karena `EventSource` tidak bisa mengirim header Authorization) menurunkan polling ke 60 detik saat stream hidup, kembali ke 7 detik saat putus. nginx tidak mem-buffer (`X-Accel-Buffering: no`). Satu koneksi PostgreSQL per stream terbuka (shortcut sampai puluhan penonton). Belum: proses ulang pesan monitor tak dikenal (mentah tetap di antrean gateway, status `UNKNOWN_DEVICE`).

**Data monitor dan job (VR-00, VR-06, migrasi `014`).** Gateway mengirim `POST /ingest/monitor-readings` (header `X-Api-Key`; server menyimpan hanya `GATEWAY_API_KEY_SHA256`) ke `monitor_readings` (staging, append-only, unik per alat + `source_event_id` + kode ukur). Worker `python -m app.worker` (`make worker`, service `worker` di compose, satu instance) tiap `VITAL_RECORDING_INTERVAL_SECONDS`: salin nilai terakhir per kode ukur per interval ke `observations` (`ON CONFLICT DO NOTHING` pada `(recording_id, measure_code, bucket_start)`), hitung `points_recorded`/`gap_intervals` (interval yang belum selesai tidak dihitung celah), tutup yang lewat `planned_end_at`, dan proses ulang perekaman yang berakhir < 30 menit lalu untuk kiriman terlambat. `observations` append-only (trigger). Simulator: `python simulate_monitor.py <external_id> --offline 3-5 --resend --late 30`.

**Baca (VR-07, VR-08).** `GET /cases/{id}/observations?from=&to=&recording_id=` (deret titik, maks 5000, tanpa agregasi per menit) dan `GET /cases/{id}/history?from=&to=&kind=` (garis waktu gabungan dari `case_events`, `case_work_logs`, `vital_recordings`; terbaru dulu, tanpa paging). Keduanya untuk Alarm Center, Site Medic, PJ Klinik, Dokter (pernah ditugaskan); setiap baca diaudit (`VIEW_VITALS`, `VIEW_HISTORY`). Catatan klinis DRAFT/SIGNED (RA-05) menyusul bersama RME terstruktur.

### Master data frontend (`src/features/master/`)

`MasterPage` (tab + tabel + form), `ResourceForm`, `FieldControl`, `ContactList`, hook `api.ts`, dan satu `ResourceDef` per resource di `resources.tsx`. Menambah master baru = menambah satu `ResourceDef` (kolom, field, skema zod, adapter ke client ter-generate, opsional `Extra` untuk panel tambahan di bawah form) dan satu entri di `SCREENS`/`TABS` di `MasterPage.tsx`. User, jadwal dokter, perangkat ada di `people.tsx`. User dan User Role punya halaman sendiri `/users` (`features/users/UsersPage.tsx`, memakai `ResourceScreen` yang sama, bukan tab master; `/master/users` dialihkan). Rute `/master/:slug` (`vessels`, `devices`, `duty-shifts`, `referral-facilities`, `asset-operators`, `transport-assets`, `ref-codes`); baris terpilih di `?item=<id>` (`new` = form tambah). Daftar master dimuat utuh dan dicari di browser. Endpoint BE: lihat bagian master data di `be/d7-master-data`.

### Pola layar CRUD (list + panel), wajib diikuti layar baru

Satu menu per fitur. Di browser (≥1360 px) bentuknya sama di antrean kasus, master data, dan Lapor Cepat:

- **Tabel di kiri** (bukan kartu), tombol "+ Tambah …" di header tabel. List kecil (master) dimuat utuh dan dicari di browser; list yang tumbuh (kasus, laporan) memakai cursor paging (20–50 baris, "Muat lebih banyak").
- **Klik baris** membuka **panel kanan** (detail, atau form tambah/ubah yang sama; `row = null` = tambah). Panel `sticky` sehingga tetap terlihat saat tabel digulir, dan bergulir sendiri bila lebih tinggi dari layar. Baris terpilih disimpan di query string (`?case=`, `?report=`, `?item=`; `item=new` = tambah) agar reload dan back/forward membuka panel yang sama.
- **Nomor di kolom pertama** (`MDS-…`) adalah link ke **halaman detail penuh** bila halaman itu ada; bila tidak ada (master, laporan), nomor membuka panel. Di panel kasus ada tombol "Lihat detail kasus".
- **Kolom terakhir: menu `⋯`** (`components/RowMenu`) untuk aksi baris, mis. "Ambil kasus (saya)". Aksi lengkap (tugaskan dokter, konfirmasi kapal, ubah status) ada di panel dan halaman detail.
- Pindah fokus ke judul panel memakai `focus({ preventScroll: true })`: tanpa itu halaman melompat saat baris diklik.
- Bila baris berpindah bagian karena aksi (laporan menjadi kasus), tampilkan toast (`lib/toast`, `Toaster` di `App`) dan arahkan panel ke record baru, agar tidak terbaca "hilang".
- Kelas bersama di `lib/listPanel.ts`: `listPanelLayout`, `sidePanel`, `selectedRow`, `onRowClick` (klik pada link/tombol/menu di dalam baris tidak membuka panel). Jangan menyalin kelas ini per layar.
- Di ponsel (`useIsPhone`) tabel dan panel tidak berdampingan: membuka baris mengganti layar daftar dengan form/detail.

Contoh: `features/cases/` (`QueuePage`, `QueueTable`, `CaseDetail`, `IntakeDetail`), `features/master/` (`MasterPage`, `ResourceForm`), `features/quick-report/` (`QuickReportPage`, `QuickReportForm`).

### Penugasan dokter (`app/api/v1/assignments.py`, `services/assignment_service.py`)

`GET /doctors/on-duty` (Alarm Center, utama dulu lalu cadangan, hanya saran), `POST /cases/{id}/doctor-assignments` (Alarm Center; kasus harus ber-PIC dan `IN_PROGRESS`), `GET /cases/{id}/doctor-assignments`, `POST /doctor-assignments/{id}/actions` (dokter ybs: `ACCEPT`/`DECLINE`/`START_CONSULT`/`COMPLETE`; Alarm Center: `REASSIGN` dengan alasan + pengganti dalam satu transaksi), `GET /doctors/me/cases`. Satu dokter aktif per kasus dijaga index DB `uq_doctor_assignments_active` plus kunci baris kasus (selalu kasus dulu, baru penugasan). `DECLINE` mengembalikan kasus ke menunggu dokter, tanpa eskalasi otomatis (`TODO(SOP)`). `CaseOut.doctor` dimuat dengan satu query per halaman antrean. FE: kolom Dokter di antrean, `DoctorCard` di panel (Alarm Center), `/` untuk role Dokter = `MyCasesPage` ("Kasus saya").
