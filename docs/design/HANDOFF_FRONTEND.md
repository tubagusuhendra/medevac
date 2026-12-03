# HANDOFF_FRONTEND.md — MEDSA (medevac) UI dari desain

Spesifikasi implementasi untuk Claude Code. Acuan perilaku: web https://case-medic-flow.vercel.app (source of truth).
Desain: https://claude.ai/artifact/7YF5MF6Bftdpq7t5G8PcvN. Referensi lokal ada di `docs/design/prototype/`:

| File | Isi |
| --- | --- |
| `prototype-all-screens.dc.html` | Semua layar dalam satu file (markup + state). Baca untuk layout, label, urutan field. Tidak bisa dijalankan di luar canvas. |
| `prototype-logic.js` | Logika prototipe: data seed, opsi dropdown, warna badge, `Ma()` status→workflow, efek tiap tombol. **Acuan perilaku utama.** |
| `alur-status.dc.html` | Diagram alur 6 tahap. |
| `../REQUIREMENTS.md` | Requirement lengkap; §0.1 = aturan inti dari web. |

Baca juga `CLAUDE.md` dan `TECHNICAL.md` di root repo. Bila bertentangan, lihat §9 di bawah (sudah diputuskan default-nya).

---

## 1. Lingkup

Bangun **7 layar** di `medevac-frontend` + endpoint backend yang dibutuhkan:

| Route | Layar | Role |
| --- | --- | --- |
| `/` | Roles (Role Switcher) | semua |
| `/site-medic` (`?case=`) | Site Medic Workspace | Site Medic |
| `/alarm-center` (`?case=`) | Emergency Medical Incident Console | Alarm Center |
| `/doctor` (`?case=`) | Medical Decision Workspace | Dokter |
| `/monitor` | Patient Monitor | semua — **TODO device** |
| `/reports` | Laporan Medical Incident | Alarm Center, (Viewer nanti) |
| `/admin` | Administrasi | Admin |

**Grafik device = TODO**: Live Patient Monitor (Site Medic, AC tab Assessment, Doctor tab Vital & Telemedicine), bar "Live monitor" di AC, halaman `/monitor`, kartu Monitor DB di Admin. Render komponen `<DeviceTodo title=... />` (kotak putus-putus kuning, teks "TODO · <judul>" + deskripsi). Jangan bangun ingest HL7.

---

## 2. Struktur kode (ikuti konvensi repo)

```
medevac-frontend/src/
├── layouts/AppShell.tsx           # sidebar + header + toast host + disclaimer
├── components/
│   ├── CaseHeader.tsx             # kartu hijau tua: nomor, pasien, badge, SLA chips, stepper, tombol utama
│   ├── WorkflowStepper.tsx        # 6 tahap
│   ├── Badges.tsx                 # PriorityBadge, SeverityBadge, StatusBadge
│   ├── SlaChips.tsx
│   ├── KvCard.tsx                 # kartu key-value (Summary, Assessment, Final Report)
│   ├── FormGrid.tsx               # render field def (input/textarea/select) dgn RHF
│   ├── DataTable.tsx              # Work Log, Audit, Reports
│   └── DeviceTodo.tsx
├── features/
│   ├── roles/RolesPage.tsx
│   ├── cases/                     # api hooks (useCases, useCase, useCaseAction), domain.ts (Ma, label, warna)
│   ├── site-medic/SiteMedicPage.tsx, MyCasesPanel.tsx, AssessmentForm.tsx
│   ├── alarm-center/AlarmCenterPage.tsx, CaseQueue.tsx, tabs/*.tsx (10 tab)
│   ├── doctor/DoctorPage.tsx, tabs/*.tsx (6 tab)
│   ├── reports/ReportsPage.tsx
│   ├── admin/AdminPage.tsx
│   └── monitor/MonitorPage.tsx
```

Server state di TanStack Query; aksi = `useMutation` → `invalidateQueries(['case', id])` + `['cases']`. Form: React Hook Form + zod. API hanya lewat client ter-generate.

---

## 3. Design tokens (Tailwind `theme.extend`)

| Token | Nilai |
| --- | --- |
| font | Inter 400–700 (body); Space Grotesk 600/700 (judul besar); JetBrains Mono 600 (nomor kasus) |
| `bg-page` | `#F1F7F5` |
| `sidebar` | bg `#EAF4F0`, border `#D5E6E0`, item aktif bg `#0F5F58` teks putih |
| `primary` | `#0F5F58` (hover `#0B4A45`) |
| `case-header` | `linear-gradient(135deg,#0B4A45,#0F6B60)`, radius 18px, teks putih |
| `stepper` | wadah putih radius 10; aktif bg `#2563EB` teks putih; selesai teks `#1D4ED8`; belum `#64748B` |
| card | putih, border `#DCE7E3`, radius 14 |
| input | h 40, border `#CFDDD8`, radius 8; disabled bg `#F4F7F6` |
| label | 11px, 600, uppercase, letter-spacing .06em, `#475569` |
| fokus | outline 2px `#2563EB` |

Badge:

| Jenis | Nilai → (bg, teks) |
| --- | --- |
| Priority | P1 Critical `#DC2626`/putih · P2 High `#EA580C`/putih · P3 Medium `#FACC15`/`#422006` · P4 Low `#CBD5E1`/`#1E293B` (garis kiri kartu antrean = warna bg) |
| Severity | Kritis `#FEE2E2`/`#B91C1C` · Observasi `#FEF3C7`/`#92400E` · Stabil `#DCFCE7`/`#166534` |
| Status | New `#DBEAFE`/`#1E40AF` · Assigned `#EDE9FE`/`#5B21B6` · Pending Information `#FEF3C7`/`#92400E` · Info Returned `#CCFBF1`/`#115E59` · Escalated `#FEE2E2`/`#B91C1C` · In Progress `#FEF9C3`/`#854D0E` · Resolved `#DCFCE7`/`#166534` · Closed `#E2E8F0`/`#334155` |
| SLA chip | sisa: `#E0F2FE`/`#075985` "Review: 15m left" · lewat: `#FEE2E2`/`#B91C1C` "Breached 7m" · selesai: `#DCFCE7`/`#166534` |

Target sentuh ≥ 40–44px. Semua tombol `<button>`, filter pakai `aria-pressed`, tab `role="tab"` + `aria-selected`.

---

## 4. Domain (wajib identik dengan web)

```ts
type Status = 'New' | 'Assigned' | 'Pending Information' | 'Escalated' | 'In Progress' | 'Resolved' | 'Closed';
type Workflow = 'Assessment Masuk' | 'Alarm Center Review' | 'Clinical Decision' | 'Evacuation Coordination' | 'Hospital Handover' | 'Closed';
type Priority = 'P1' | 'P2' | 'P3' | 'P4';
type Severity = 'Kritis' | 'Observasi' | 'Stabil';
const EVAC_STATUS = ['Belum Dimulai','Menunggu Keputusan Klinis','Evakuasi Diminta','Aset Ditugaskan','Dalam Perjalanan','Pasien Dijemput','Tiba di Rumah Sakit','Serah Terima Selesai'];

function workflowOf(status: Status, prev: Workflow): Workflow {   // = Ma() di web
  switch (status) {
    case 'New': case 'Pending Information': return 'Assessment Masuk';
    case 'Assigned': return 'Alarm Center Review';
    case 'Escalated': return 'Clinical Decision';
    case 'In Progress': return prev === 'Hospital Handover' ? 'Hospital Handover' : 'Evacuation Coordination';
    case 'Resolved': return (prev === 'Assessment Masuk' || prev === 'Alarm Center Review') ? 'Alarm Center Review' : 'Hospital Handover';
    case 'Closed': return 'Closed';
  }
}
const editableBySiteMedic = (c) => c.status === 'Pending Information' || (c.status === 'New' && c.workflow === 'Assessment Masuk');
const displayStatus = (c) => c.status === 'New' && c.infoReturnedAt ? 'Info Returned' : c.status;
const isCritical = (c) => (c.priority === 'P1' || c.severity === 'Kritis') && !c.clinical.submitted;
const SLA_MIN = { response: 30, review: 15, decision: 30, evac: 60, handover: 120 }; // response/decision/evac/handover dari createdAt, review dari updatedAt
const isSlaBreach = (c) => ['response','review','decision','evac'].some(k => remaining(c,k) < 0);
```

Draft baru: `caseNumber = MED-<YYYY>-<6 digit>` dari sequence backend, `priority P3`, `severity Observasi`, `classification Trauma`, `status New`, `workflow Assessment Masuk`, `submitted=false`.

Opsi dropdown (lihat `prototype-logic.js`): COMPANIES (7), CLASSES (8), FACIL (6), LOCSRC (4), DOCTORS (4), HOSPITALS (5), DECISIONS (4), evakuasi type (Ambulans, Helikopter, Marine Vessel). Simpan sebagai `ref_codes`/master, bukan hardcode di komponen.

---

## 5. Aksi (efek persis; setiap aksi menulis timeline + work log + audit sesuai kolom)

| # | Pemicu (UI) | Syarat | Perubahan | Timeline / Work log type / Audit action |
| --- | --- | --- | --- | --- |
| A1 | SM "New Emergency Case" | — | buat draft | "Emergency Case dibuat oleh Site Medic" |
| A2 | SM "Save Draft" | editable | simpan field | WL Assessment Update "Draft disimpan." |
| A3 | SM "Submit to Alarm Center" | editable; nama karyawan + nama lokasi terisi | draft → `New`, workflow `Alarm Center Review`, submitted. Dari Pending Information → `New` + `infoReturnedAt=now` | "Assessment dikirim…" / "Site Medic mengirim informasi tambahan" · WL Assessment Update · Audit `Update Status` / `Resubmit Assessment` |
| A4 | SM "Delete" | lihat §9 | hapus case | — |
| A5 | AC buka case `New` dari antrean | — | → `Assigned`, workflow AC Review, hapus `infoReturnedAt`; toast "Case di-claim (Assigned)." | "Alarm Center membuka case (New → Assigned)" / "Alarm Center menerima update dari Site Medic" · Audit `Claim Case` / `Acknowledge Info Return` |
| A6 | AC "Save Review" | bukan Closed | simpan review; sinkron classification/priority/severity ke case | WL Alarm Center Review |
| A7 | AC "Resolve by Alarm Center" | Assigned / In Progress / Escalated | → `Resolved` (workflow AC Review) | "Case diselesaikan oleh Alarm Center (Resolved)" · Audit `Alarm Decision` |
| A8 | AC "Request More Information" | Assigned / In Progress | → `Pending Information` | "Alarm Center meminta informasi tambahan (Pending Information)" · Audit `Alarm Decision` |
| A9 | AC "Escalate to Doctor" | Assigned / In Progress; **Assigned Doctor wajib** (else toast "Pilih dokter di field Assigned Doctor sebelum Escalate.") | → `Escalated`; evac `Belum Dimulai` → `Menunggu Keputusan Klinis` | "Case dieskalasi ke <dokter>" · Audit `Alarm Decision` |
| A10 | AC "Proceed to Evacuation" | Assigned / In Progress | → `In Progress`, workflow Evac Coordination; evac (Belum Dimulai/Menunggu) → `Evakuasi Diminta` | "Alarm Center melanjutkan ke Evacuation Coordination" |
| A11 | AC "Close Case" | **hanya Resolved** | → `Closed` | "Case ditutup (Closed)" · WL Closure (closure notes) · Audit `Close Case` |
| A12 | Dokter "Recommend Evacuation" / "Recommend Hospital Referral" | belum submit | isi field rekomendasi bila kosong | toast |
| A13 | Dokter "Submit to Alarm Center" | belum submit | `clinical.submitted=true`, → `In Progress`, workflow Evac Coordination; bila ada evacuationRecommendation → evac `Evakuasi Diminta` | "Clinical Decision dikirim oleh <dokter>" · WL Clinical Decision · Audit `Submit Clinical Decision` |
| A14 | AC "Request Ambulans/Helikopter/Marine Vessel" | bukan Closed | set evacuation.type | WL Evacuation Coordination |
| A15 | AC "Update Evacuation Status" | bukan Closed | simpan evacuation.*; bila status Pasien Dijemput / Tiba di RS dan case In Progress → workflow Hospital Handover | "Evakuasi: <status>" · Audit `Update Evacuation` |
| A16 | AC "Confirm Hospital Handover" | In Progress | evac `Serah Terima Selesai`, → `Resolved`, workflow Hospital Handover | "Serah terima RS dikonfirmasi" · WL Hospital Handover |
| A17 | "Add Work Log" (AC, Dokter, SM) | catatan tidak kosong | tambah WL dgn type terpilih | — |

Setelah A3/A8/A9/A13 tampilkan toast dengan tombol pindah role ("Buka sebagai Alarm Center/Site Medic/Dokter") — di produksi tombol ini hanya muncul bila user punya role tujuan.

Tombol utama header AC per status: New "Start review (claim)" · Assigned/Info Returned "Apply review decision" (buka tab Review) · Pending Information "Waiting on Site Medic" (disabled) · Escalated "Open Doctor workspace" · In Progress "Coordinate evacuation" (tab Evacuation) · Resolved "Close case" (tab Review) · Closed "Case closed".

---

## 6. Layar

### 6.1 Roles `/`
Judul "Enter as your **operational role**", subjudul, chip Site → Alarm → Doctor, "Pilih role", "Saat ini aktif: <role>", 3 kartu gradien (01 FIELD INTAKE Site Medic teal, 02 OPS CONSOLE Alarm Center biru-teal, 03 CLINICAL DECISION Dokter Spesialis hijau) berisi deskripsi, SIGNED IN AS, tombol "✓ Active"/"Enter →". Footer: "Tiga role operasional tersedia…", tombol Reset data (**hanya `APP_DEMO_MODE`**). Produksi: kartu hanya untuk role milik akun (pilih konteks FR-01).

### 6.2 Site Medic `/site-medic`
- Kiri **My cases** (lebar ~280): badge jumlah, filter All/Editable/Pending/Locked, kartu (nama, badge priority, nomor mono, status, Editable/Locked; garis kiri warna priority).
- Kanan: breadcrumb "Field intake · Editable|Read-only · New draft|Existing case", judul, tombol "+ New Emergency Case".
- `CaseHeader` (nomor, "nama · site" atau "Untitled patient · No site yet", badge status/priority/severity, stepper).
- Banner kuning bila locked: "Case ini tidak dapat diedit (status: X)." Banner Pending Information berisi `review.notesForSiteMedic`.
- 4 kartu meta: Source, Created by, Classification, Created at.
- Grid 2 kolom: **Patient / SAMPLE history** (Nama Karyawan, NIP, Company, Usia, Last Meal, Allergies Ya/Tidak + detail, Medications Ya/Tidak + detail, Past Medical History, Events/Kronologi/Mekanisme Trauma) | `DeviceTodo` Live Patient Monitor + kartu snapshot vital (HR, BP, SPO2, RR, TEMP, EKG Ch1–6).
- **GPS Location**: Nama Lokasi, Jenis Fasilitas, Location Source, Lat, Lng, Accuracy, Timestamp; tombol Ambil Lokasi Saat Ini (Geolocation API), Input Manual, Refresh; hint.
- **Field Situation**: Waktu Kejadian, Kondisi Lapangan, Tambahan Kronologi, Risiko Lingkungan, Akses Evakuasi.
- **Attachments**: Upload Foto/Video/Dokumen (tombol saja; storage = S2+).
- **Medical Work Log** + input "Tambahkan catatan work log…" + Add.
- Action bar sticky bawah: Telemedicine (soon, disabled) · Save Draft · Delete · Submit to Alarm Center. Semua field & tombol disabled bila tidak editable.

### 6.3 Alarm Center `/alarm-center`
- Bar **Live monitor** = `DeviceTodo`.
- Kiri **Case queue**: jumlah, search (nama/case/site), select Filter (All, New, Need Review, Info Returned, Pending Information, Escalated, In Progress, Evacuation, Resolved, Closed, SLA Breach, Critical), select Sort (Priority default, Severity, SLA, Newest, Oldest), chip cepat Need Review / Critical / Info Returned / SLA Breach (+ jumlah), kartu kasus (nama, badge P, status pendek "In prog.", nomor · site, "Xm lalu" merah bila breach). Antrean hanya case `submitted`. Klik case `New` = A5.
- Kanan: empty "Pilih incident dari antrian untuk membuka Emergency Case workspace." / `CaseHeader` (eyebrow EMERGENCY CASE, nama besar, "site · klasifikasi · Workflow X", badge, "Doctor: …", tombol utama, "Updated …", 5 SLA chip, stepper).
- 10 tab:
  1. **Summary** — 2 KvCard: Emergency Case Information (Case Number, Patient·NIP, Location·Facility, Priority, Severity, Classification, Status, Assigned Doctor, Created, Updated) & Incident Metadata (Source, Channel, Location Source, Owner, Assigned Team, Current Status, Medical Workflow, Evacuation, Hospital).
  2. **Assessment** — DeviceTodo, snapshot vital, KvCard SAMPLE, GPS, Field Situation, Attachments.
  3. **Alarm Center Review** — form 3 kolom: Classification, Priority, Severity, Case Type, Assigned Doctor, Alarm Center Decision, Review Notes, Escalation Reason, Notes for Doctor, Notes for Site Medic, Closure Notes; tombol A6–A11; hint "Pilih dokter di field Assigned Doctor sebelum Escalate…". Disabled saat status New (belum claim) atau Closed.
  4. **Clinical Decision** — read-only hasil dokter, atau "Clinical Decision belum diperlukan." / "Menunggu keputusan dari <dokter>."
  5. **Evacuation & Referral** — form: Evacuation Status (8), Evacuation Type, From, To, Hospital Destination, Hospital Contact, ETA, Evacuation PIC, Coordination Notes; tombol A14–A16; kartu "Peta Lokasi Pasien" (placeholder + koordinat).
  6. **Medical Work Log** — tabel Timestamp/User/Role/Type/Notes + select type + input + Add Work Log.
  7. **Timeline** — list vertikal waktu · user · pesan.
  8. **Audit Trail** — tabel Timestamp, User, Role, Action, Field, Previous, New, IP, Device.
  9. **Final Report** — hanya Resolved/Closed (else pesan). Tombol Generate, Download PDF, Print; 12 bagian (Executive Summary … Hospital Referral).
  10. **Executive View** — 8 KPI (Kasus hari ini, Kasus kritis, Evakuasi berjalan, Telemedicine aktif, rata-rata Response/Review/Keputusan klinis/Evakuasi) + 8 placeholder chart "Belum ada chart".

### 6.4 Doctor `/doctor`
- Kiri **Escalated queue**: case dengan `assignedDoctor` dan status Escalated/In Progress; search.
- Kanan: empty "Pilih case dari antrian, atau tunggu eskalasi dari Alarm Center." + tombol "Ke Alarm Center"; `CaseHeader` eyebrow CLINICAL DECISION, tombol "Isi Clinical Decision" saat Escalated.
- 6 tab: **Patient Summary** (KvCard pasien + Escalation context: Notes dari AC, Escalation Reason, Assigned Doctor, Alarm Decision, Priority, Severity) · **Assessment** · **Vital Sign & EKG** (DeviceTodo + snapshot) · **Telemedicine** (DeviceTodo + "Sesi video belum dimulai") · **Clinical Decision** (16 field: Clinical Notes, Remote Examination Summary, Diagnosis Utama, Diagnosis Banding, Risk Level [ph Low/Moderate/High], Emergency Classification [ph Immediate/Urgent/Delayed], Medication Instruction, Dose, Administration Method, Drug Safety Notes, Execution/Monitoring/Stabilization Instruction, Evacuation Recommendation, Hospital Referral Recommendation, Priority Notes; tombol Save Draft, Recommend Evacuation, Recommend Hospital Referral, Submit to Alarm Center; read-only setelah submit) · **Medical Work Log**.

### 6.5 Monitor `/monitor`
8 KPI kosong (Clinics, Beds, Patients, Live Vitals, Waveforms, Active Alarms, Unread Alerts, HL7 Logs) + `DeviceTodo` besar.

### 6.6 Reports `/reports`
Header "Reporting / Laporan Medical Incident" + Export PDF, Export Excel, Print (ekspor tercatat audit). 14 KPI (Total, New, Pending Info, Escalated, Resolved, Closed, Critical P1, SLA Breach, Evacuations, Avg Response/Review/Clinical/Evac/Handover). Tabel: Case Report (15 kolom), Evacuation Report, SLA Report, Hospital Referral (kolom di prototipe).

### 6.7 Admin `/admin`
Header + Reset data kasus (demo) + Sync DB. Kartu: Monitor DB (TODO), Users, Dokter Spesialis (daftar), Rumah Sakit Rujukan (daftar), Clinics, Beds, Vital parameter thresholds, API keys, Alarm codes, User sessions — empty state "Tidak ada data." bila kosong.

### 6.8 Shell
Sidebar: MEDSA / EMERGENCY OPS; grup WORKSPACE (Roles, Monitor), CLINICAL OPS (Site Medic [badge Pending Information], Alarm Center [badge New+Assigned], Doctor [badge Escalated]), SYSTEM (Reports, Admin); footer "v0.1 · MEDSA". Header: judul layar + chip OPS, subjudul "Emergency medical incident coordination", tanggal-jam, "Systems nominal", user chip (inisial, nama, role). Toast di bawah header (sukses hijau, error merah, info biru) dengan tombol aksi opsional. Disclaimer di bawah setiap halaman.

---

## 7. Backend yang dibutuhkan (usulan, sesuaikan dengan `TECHNICAL.md`)

| Method & path | Pakai untuk |
| --- | --- |
| `GET /v1/cases?view=site|alarm|doctor&status=&q=&sort=` | antrean (filter scope di repository) |
| `GET /v1/cases/{id}` | detail + workLog + timeline + audit |
| `POST /v1/cases` | A1 draft |
| `PATCH /v1/cases/{id}` | A2 / A6 / simpan draft klinis / field evakuasi (hanya bila status mengizinkan) |
| `POST /v1/cases/{id}/actions` `{action, ...}` | `SUBMIT_ASSESSMENT` (A3), `CLAIM` (A5), `ALARM_DECISION {decision}` (A7–A10), `CLOSE` (A11), `SUBMIT_CLINICAL` (A13), `UPDATE_EVACUATION` (A15), `CONFIRM_HANDOVER` (A16) |
| `DELETE /v1/cases/{id}` | A4 (lihat §9) |
| `POST /v1/cases/{id}/work-logs` | A17 |
| `GET /v1/reports/summary`, `/v1/reports/{cases|evacuations|sla|referrals}` | Reports |

Semua aksi: satu transaksi (lock → validasi transisi → update → timeline/work log/audit → commit), amplop `ApiResponse`, kode error stabil (`INVALID_TRANSITION`, `DOCTOR_REQUIRED`, `CASE_ALREADY_CLAIMED`, `CASE_LOCKED`).

---

## 8. Urutan kerja untuk Claude Code

1. Tokens Tailwind + `AppShell`, `Badges`, `WorkflowStepper`, `CaseHeader`, `SlaChips`, `KvCard`, `FormGrid`, `DataTable`, `DeviceTodo`. Story/test render.
2. `features/cases/domain.ts` (§4) + unit test semua transisi tabel §5 (A3–A16) dan `workflowOf`, `editableBySiteMedic`, `isCritical`, `isSlaBreach`.
3. Backend: model + migrasi kolom yang belum ada (lihat `REQUIREMENTS.md` §0.1 Data kasus), service aksi §7, test transisi + otorisasi.
4. `make gen-client`, hooks TanStack Query.
5. Site Medic page (§6.2).
6. Alarm Center page (§6.3) — tab Summary, Assessment, Review, Clinical Decision, Evacuation dulu; lalu Work Log, Timeline, Audit, Final Report, Executive View.
7. Doctor page (§6.4).
8. Roles, Reports, Admin, Monitor (§6.1, 6.5–6.7).
9. E2E Playwright: alur penuh = buat draft → submit → AC claim → Request More Information → SM resubmit → AC escalate (tanpa dokter → error, lalu dengan dokter) → dokter submit + recommend evacuation → AC update evac Pasien Dijemput → Confirm Hospital Handover → Close Case → Final Report tampil.

Definisi selesai per langkah: `make lint` dan `make test` hijau, layar cocok dengan prototipe (label, urutan field, status/badge), semua aksi menulis timeline + work log + audit.

---

## 9. Konflik dengan `CLAUDE.md` dan default yang dipakai

| Topik | Web (acuan) | `CLAUDE.md` | **Default untuk implementasi** |
| --- | --- | --- | --- |
| Claim | Otomatis saat case New dibuka | CLAIM 409 bila sudah ada PIC | Buka case New memanggil `CLAIM`; bila 409 tampilkan toast "Case sudah diambil operator lain" dan muat ulang. Perilaku web tetap, aturan 409 tetap. |
| Delete | Site Medic bisa hapus case | Event append-only | Delete **hanya untuk draft yang belum pernah dikirim** (`submitted=false`); case terkirim: tombol Delete disembunyikan. `TODO(SOP)` konfirmasi. |
| Alasan aksi | Tidak wajib | REASON_REQUIRED untuk ubah prioritas/close/reopen | Close Case wajib Closure Notes; ubah prioritas via Review memakai Review Notes (opsional). `TODO(SOP)`. |
| Reopen / Takeover | Tidak ada di web | Ada di state machine | Tidak dibangun di UI sprint ini; API tetap. |
| Prioritas | P1–P4 + Kritis/Observasi/Stabil | Merah/Kuning/Hijau placeholder | Pakai P1–P4 + severity web, disimpan di `ref_codes`. |
| Device | Live HL7 | Ingest di luar sprint | `DeviceTodo`. |
| Role switch | Bebas (demo) | Akses dicek backend per scope | Role switcher bebas hanya bila `VITE_DEMO_MODE=true`; selain itu dari konteks login. |
