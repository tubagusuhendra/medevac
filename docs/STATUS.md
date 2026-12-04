Langkah 3 handoff (backend) selesai di feat/design-handoff (belum di-push). make lint dan make test hijau: backend 204 lulus, frontend 157 lulus.

Berkas yang berubah:
- migrations/versions/010_case_web_flow.py (baru): status web (NEW … CLOSED), workflow, P1–P4, severity, classification, evacuation_status, submitted_at/info_returned_at/deleted_at, bagian form JSONB (patient, vital, geo, field_situation, review, clinical, evacuation), tabel case_work_logs (append-only), trigger kunci keputusan klinis setelah submit, ref_codes opsi web. Kasus lama dipetakan (NEW_REPORT/AWAITING_PIC → NEW, IN_PROGRESS → ASSIGNED, READY_TO_CLOSE → RESOLVED, RED/YELLOW/GREEN → P1/P2/P3). Nomor kasus baru MED-YYYY-NNNNNN.
- app/domain/state_machines.py: tabel transisi §5 + workflow_of (= Ma()) + editable_by_site_medic + ACTION_ROLES.
- app/services/case_service.py: aksi A3, A5, A7–A11, A13, A15, A16 (+ VERIFY_VESSEL, TAKEOVER, REOPEN untuk API); create_draft (A1), delete_draft (A4, hanya draft belum terkirim), update_case (A2, A6, A14, draft klinis), add_work_log (A17). Tiap aksi: timeline + work log + audit + outbox dalam satu transaksi. ESCALATE membuat doctor_assignments di transaksi yang sama.
- app/api/v1/cases.py: POST /cases/drafts, PATCH /cases/{id}, DELETE /cases/{id}, GET/POST /cases/{id}/work-logs, GET /cases/{id}/audit; CaseOut/CaseDetailOut membawa field web. Viewer tanpa identitas/klinis.
- Dihapus: MARK_READY, RESUME, CHANGE_PRIORITY, setting MARK_READY_REQUIRES_CONSULTATION_DONE (boleh dihapus dari .env).

Test yang ditambah: tests/api/test_case_flow.py, 18 test. Alur penuh §8.9 lewat API, draft privat + hapus, CLAIM 409, matriks role per aksi, kepemilikan bagian form, Viewer, pencarian, work log, kunci klinis di DB, constraint DB, work log append-only. Test lama disesuaikan ke status baru.

Keputusan (log):
- SUBMIT_CLINICAL hanya dari Escalated (prototipe: kapan saja sebelum submit). Domain FE perlu diselaraskan di langkah 4.
- Close Case: Closure Notes dikirim sebagai `reason` (wajib, TODO(SOP)).
- CLAIM oleh PIC yang sama boleh (acknowledge info return); operator lain → 409.
- Shortcut: keputusan klinis di kolom cases.clinical, belum di clinical_notes (SIGNED/addendum). Pindah saat RME signing dibangun.

Hal yang belum:
- Frontend masih memakai kode status lama (antrean, CaseActions, labels). Langkah 4: make gen-client, hooks TanStack Query, selaraskan domain.ts ke kode API (NEW, ASSIGNED, P1, CRITICAL, …).
- Kolom IP/Device di Audit Trail belum diisi (null).
- Endpoint reports (§7 /v1/reports/*) belum; dikerjakan bersama layar Reports (langkah 8).
- Branch masih campuran be/fe (feat/design-handoff); pecah ke be/… dan fe/… saat buka PR bila diminta.

Langkah berikutnya: 4 — make gen-client + hooks.
