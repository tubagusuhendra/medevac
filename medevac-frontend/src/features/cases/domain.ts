/**
 * Case domain from docs/design/HANDOFF_FRONTEND.md §4–§5, mirrored from
 * docs/design/prototype/prototype-logic.js (`Ma()`, `act()`, button handlers). Pure functions, no I/O:
 * the backend enforces the same rules; the UI uses these to enable buttons and show the next state.
 *
 * `apply(c, action)` returns the new case plus what to log (timeline / work log / audit), or an error.
 */
import type { Priority, Severity, Workflow } from '../../components/tokens'

export type Status = 'New' | 'Assigned' | 'Pending Information' | 'Escalated' | 'In Progress' | 'Resolved' | 'Closed'

export const EVAC_STATUS = [
  'Belum Dimulai',
  'Menunggu Keputusan Klinis',
  'Evakuasi Diminta',
  'Aset Ditugaskan',
  'Dalam Perjalanan',
  'Pasien Dijemput',
  'Tiba di Rumah Sakit',
  'Serah Terima Selesai',
] as const
export type EvacStatus = (typeof EVAC_STATUS)[number]
export type EvacType = 'Ambulans' | 'Helikopter' | 'Marine Vessel'

/** Only the fields the rules read; screens carry the full case. */
export type CaseState = {
  status: Status
  workflow: Workflow
  priority: Priority
  severity: Severity
  classification: string
  submitted: boolean
  infoReturnedAt: string | null
  createdAt: string
  updatedAt: string
  patient: { name: string }
  geo: { siteName: string }
  review: {
    classification: string
    priority: Priority | ''
    severity: Severity | ''
    assignedDoctor: string
    decision: string
    closureNotes: string
    reviewNotes: string
  }
  clinical: { submitted: boolean; evacuationRecommendation: string; hospitalReferralRecommendation: string; diagnosisUtama: string }
  evacuation: { status: EvacStatus; type: EvacType | ''; hospital: string }
}

// ---------------------------------------------------------------- derived values (§4)

/** = `Ma()` in the prototype. */
export function workflowOf(status: Status, prev: Workflow): Workflow {
  switch (status) {
    case 'New':
    case 'Pending Information':
      return 'Assessment Masuk'
    case 'Assigned':
      return 'Alarm Center Review'
    case 'Escalated':
      return 'Clinical Decision'
    case 'In Progress':
      return prev === 'Hospital Handover' ? 'Hospital Handover' : 'Evacuation Coordination'
    case 'Resolved':
      return prev === 'Assessment Masuk' || prev === 'Alarm Center Review' ? 'Alarm Center Review' : 'Hospital Handover'
    case 'Closed':
      return 'Closed'
  }
}

export const editableBySiteMedic = (c: Pick<CaseState, 'status' | 'workflow'>): boolean =>
  c.status === 'Pending Information' || (c.status === 'New' && c.workflow === 'Assessment Masuk')

export const displayStatus = (c: Pick<CaseState, 'status' | 'infoReturnedAt'>) =>
  c.status === 'New' && c.infoReturnedAt ? ('Info Returned' as const) : c.status

export const isCritical = (c: Pick<CaseState, 'priority' | 'severity'> & { clinical: Pick<CaseState['clinical'], 'submitted'> }): boolean =>
  (c.priority === 'P1' || c.severity === 'Kritis') && !c.clinical.submitted

export const SLA_MIN = { response: 30, review: 15, decision: 30, evac: 60, handover: 120 } as const
export type SlaKind = keyof typeof SLA_MIN

/** Minutes left (negative = breached). Review counts from the last update, the others from creation. */
export function slaRemaining(c: Pick<CaseState, 'createdAt' | 'updatedAt'>, kind: SlaKind, now: number): number {
  const from = Date.parse(kind === 'review' ? c.updatedAt : c.createdAt)
  return SLA_MIN[kind] - Math.floor((now - from) / 60_000)
}

/** Breach = response, review, decision or evac past its limit, while the case is still open. */
export const isSlaBreach = (c: Pick<CaseState, 'status' | 'createdAt' | 'updatedAt'>, now: number): boolean =>
  c.status !== 'Resolved' &&
  c.status !== 'Closed' &&
  (['response', 'review', 'decision', 'evac'] as const).some((k) => slaRemaining(c, k, now) < 0)

const PRIORITY_RANK: Record<Priority, number> = { P1: 0, P2: 1, P3: 2, P4: 3 }
const SEVERITY_RANK: Record<Severity, number> = { Kritis: 0, Observasi: 1, Stabil: 2 }
/** Queue default sort: priority P1 first, then severity Kritis first. */
export const byPriority = (a: Pick<CaseState, 'priority' | 'severity'>, b: Pick<CaseState, 'priority' | 'severity'>) =>
  PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]

// ---------------------------------------------------------------- actions (§5)

export type Action =
  | { type: 'SAVE_DRAFT' } // A2
  | { type: 'SUBMIT_ASSESSMENT' } // A3
  | { type: 'CLAIM' } // A5
  | { type: 'SAVE_REVIEW' } // A6
  | { type: 'RESOLVE' } // A7
  | { type: 'REQUEST_INFO' } // A8
  | { type: 'ESCALATE' } // A9
  | { type: 'PROCEED_EVACUATION' } // A10
  | { type: 'CLOSE' } // A11
  | { type: 'SUBMIT_CLINICAL'; doctor: string } // A13
  | { type: 'REQUEST_EVAC_TYPE'; evacType: EvacType } // A14
  | { type: 'UPDATE_EVACUATION'; evacStatus: EvacStatus } // A15
  | { type: 'CONFIRM_HANDOVER' } // A16

export type Log = {
  timeline?: string
  workLog?: { type: string; notes: string }
  audit?: { action: string; field: string; previous: string; next: string }
}
export type Result = { ok: true; next: CaseState; log: Log } | { ok: false; code: string; message: string }

const fail = (code: string, message: string): Result => ({ ok: false, code, message })
const NOT_ALLOWED = (a: string, s: Status) => fail('INVALID_TRANSITION', `${a} tidak bisa pada status ${s}`)
const canDecide = (s: Status) => s === 'Assigned' || s === 'In Progress'

/** Patch + status change with the workflow derived like the prototype's `act()`. */
function change(c: CaseState, patch: Partial<CaseState>): CaseState {
  const n: CaseState = { ...c, ...patch }
  if (patch.status && !patch.workflow) n.workflow = workflowOf(patch.status, c.workflow)
  return n
}
const statusAudit = (action: string, prev: Status, next: Status) => ({ action, field: 'status', previous: prev, next })

/** Review fields override case fields when set (prototype `syncReview`). */
function syncReview(c: CaseState): CaseState {
  const r = c.review
  return {
    ...c,
    classification: r.classification || c.classification,
    priority: r.priority || c.priority,
    severity: r.severity || c.severity,
  }
}

function decide(c: CaseState, name: string, patch: Partial<CaseState>, message: string): Result {
  const synced = syncReview(c)
  const next = change(synced, { ...patch, review: { ...synced.review, decision: name } })
  return {
    ok: true,
    next,
    log: {
      timeline: message,
      workLog: { type: 'Alarm Center Review', notes: message },
      audit: statusAudit('Alarm Decision', c.status, next.status),
    },
  }
}

export function apply(c: CaseState, a: Action): Result {
  switch (a.type) {
    case 'SAVE_DRAFT': {
      if (!editableBySiteMedic(c)) return fail('CASE_LOCKED', `Case ini tidak dapat diedit (status: ${c.status}).`)
      return { ok: true, next: c, log: { workLog: { type: 'Assessment Update', notes: 'Draft disimpan.' } } }
    }

    case 'SUBMIT_ASSESSMENT': {
      if (!editableBySiteMedic(c)) return fail('CASE_LOCKED', `Case ini tidak dapat diedit (status: ${c.status}).`)
      if (!c.patient.name.trim() || !c.geo.siteName.trim())
        return fail('VALIDATION_ERROR', 'Lengkapi Nama Karyawan dan Nama Lokasi sebelum submit.')
      const resubmit = c.status === 'Pending Information'
      const next = change(c, {
        status: 'New',
        workflow: 'Alarm Center Review',
        submitted: true,
        infoReturnedAt: resubmit ? new Date().toISOString() : c.infoReturnedAt,
      })
      return {
        ok: true,
        next,
        log: {
          timeline: resubmit ? 'Site Medic mengirim informasi tambahan' : 'Assessment dikirim ke Alarm Center',
          workLog: {
            type: 'Assessment Update',
            notes: resubmit ? 'Informasi tambahan dikirim ke Alarm Center.' : 'Assessment awal dikirim ke Alarm Center.',
          },
          audit: statusAudit(resubmit ? 'Resubmit Assessment' : 'Update Status', c.status, 'New'),
        },
      }
    }

    case 'CLAIM': {
      if (c.status !== 'New') return NOT_ALLOWED('Claim', c.status)
      const returned = !!c.infoReturnedAt
      return {
        ok: true,
        next: change(c, { status: 'Assigned', workflow: 'Alarm Center Review', infoReturnedAt: null }),
        log: {
          timeline: returned ? 'Alarm Center menerima update dari Site Medic' : 'Alarm Center membuka case (New → Assigned)',
          audit: statusAudit(returned ? 'Acknowledge Info Return' : 'Claim Case', 'New', 'Assigned'),
        },
      }
    }

    case 'SAVE_REVIEW': {
      if (c.status === 'Closed') return NOT_ALLOWED('Save Review', c.status)
      return {
        ok: true,
        next: syncReview(c),
        log: { workLog: { type: 'Alarm Center Review', notes: c.review.reviewNotes || 'Review disimpan.' } },
      }
    }

    case 'RESOLVE': // A7: also allowed from Escalated (prototype enables it there)
      if (!(canDecide(c.status) || c.status === 'Escalated')) return NOT_ALLOWED('Resolve', c.status)
      return decide(c, 'Resolve by Alarm Center', { status: 'Resolved', workflow: 'Alarm Center Review' }, 'Case diselesaikan oleh Alarm Center (Resolved)')

    case 'REQUEST_INFO': // A8
      if (!canDecide(c.status)) return NOT_ALLOWED('Request More Information', c.status)
      return decide(c, 'Request More Information', { status: 'Pending Information' }, 'Alarm Center meminta informasi tambahan (Pending Information)')

    case 'ESCALATE': {
      // A9
      if (!canDecide(c.status)) return NOT_ALLOWED('Escalate', c.status)
      if (!c.review.assignedDoctor) return fail('DOCTOR_REQUIRED', 'Pilih dokter di field Assigned Doctor sebelum Escalate.')
      const evac = c.evacuation.status === 'Belum Dimulai' ? 'Menunggu Keputusan Klinis' : c.evacuation.status
      return decide(
        c,
        'Escalate to Specialist Doctor',
        { status: 'Escalated', evacuation: { ...c.evacuation, status: evac } },
        `Case dieskalasi ke ${c.review.assignedDoctor}`,
      )
    }

    case 'PROCEED_EVACUATION': {
      // A10
      if (!canDecide(c.status)) return NOT_ALLOWED('Proceed to Evacuation', c.status)
      const early = c.evacuation.status === 'Belum Dimulai' || c.evacuation.status === 'Menunggu Keputusan Klinis'
      return decide(
        c,
        'Proceed to Evacuation Coordination',
        {
          status: 'In Progress',
          workflow: 'Evacuation Coordination',
          evacuation: { ...c.evacuation, status: early ? 'Evakuasi Diminta' : c.evacuation.status },
        },
        'Alarm Center melanjutkan ke Evacuation Coordination',
      )
    }

    case 'CLOSE': {
      // A11: only from Resolved; closure notes are required (HANDOFF §9 default)
      if (c.status !== 'Resolved') return NOT_ALLOWED('Close Case', c.status)
      if (!c.review.closureNotes.trim()) return fail('REASON_REQUIRED', 'Isi Closure Notes sebelum menutup case.')
      return {
        ok: true,
        next: change(c, { status: 'Closed', workflow: 'Closed' }),
        log: {
          timeline: 'Case ditutup (Closed)',
          workLog: { type: 'Closure', notes: c.review.closureNotes },
          audit: statusAudit('Close Case', 'Resolved', 'Closed'),
        },
      }
    }

    case 'SUBMIT_CLINICAL': {
      // A13
      if (c.clinical.submitted) return fail('INVALID_TRANSITION', 'Clinical Decision sudah dikirim ke Alarm Center.')
      // Backend rule: doctors only get a case through escalation (prototype allowed any status).
      if (c.status !== 'Escalated') return NOT_ALLOWED('Submit Clinical Decision', c.status)
      const evac = !!c.clinical.evacuationRecommendation
      const next = change(c, {
        status: 'In Progress',
        workflow: 'Evacuation Coordination',
        clinical: { ...c.clinical, submitted: true },
        evacuation: { ...c.evacuation, status: evac ? 'Evakuasi Diminta' : c.evacuation.status },
      })
      return {
        ok: true,
        next,
        log: {
          timeline: `Clinical Decision dikirim oleh ${a.doctor}`,
          workLog: { type: 'Clinical Decision', notes: `Diagnosis: ${c.clinical.diagnosisUtama || '—'}` },
          audit: statusAudit('Submit Clinical Decision', c.status, 'In Progress'),
        },
      }
    }

    case 'REQUEST_EVAC_TYPE': // A14
      if (c.status === 'Closed') return NOT_ALLOWED('Request evacuation', c.status)
      return {
        ok: true,
        next: { ...c, evacuation: { ...c.evacuation, type: a.evacType } },
        log: { workLog: { type: 'Evacuation Coordination', notes: `Request ${a.evacType}` } },
      }

    case 'UPDATE_EVACUATION': {
      // A15
      if (c.status === 'Closed') return NOT_ALLOWED('Update Evacuation', c.status)
      const late = a.evacStatus === 'Pasien Dijemput' || a.evacStatus === 'Tiba di Rumah Sakit'
      const next: CaseState = {
        ...c,
        evacuation: { ...c.evacuation, status: a.evacStatus },
        workflow: late && c.status === 'In Progress' ? 'Hospital Handover' : c.workflow,
      }
      return {
        ok: true,
        next,
        log: {
          timeline: `Evakuasi: ${a.evacStatus}`,
          workLog: { type: 'Evacuation Coordination', notes: `Status evakuasi: ${a.evacStatus}` },
          audit: { action: 'Update Evacuation', field: 'evacuation.status', previous: c.evacuation.status, next: a.evacStatus },
        },
      }
    }

    case 'CONFIRM_HANDOVER': // A16
      if (c.status !== 'In Progress') return NOT_ALLOWED('Confirm Hospital Handover', c.status)
      return {
        ok: true,
        next: change(c, {
          status: 'Resolved',
          workflow: 'Hospital Handover',
          evacuation: { ...c.evacuation, status: 'Serah Terima Selesai' },
        }),
        log: {
          timeline: 'Serah terima RS dikonfirmasi',
          workLog: { type: 'Hospital Handover', notes: `Pasien diserahterimakan ke ${c.evacuation.hospital || 'RS'}` },
          audit: statusAudit('Update Status', 'In Progress', 'Resolved'),
        },
      }
  }
}

/**
 * Main header button for Alarm Center per status (§5, last paragraph). Order follows the prototype:
 * `New` is checked before "info returned", so a returned case still starts with a claim.
 */
export function alarmPrimaryAction(c: Pick<CaseState, 'status' | 'infoReturnedAt'>): { label: string; enabled: boolean } {
  if (c.status === 'Closed') return { label: 'Case closed', enabled: false }
  if (c.status === 'New') return { label: 'Start review (claim)', enabled: true }
  if (c.status === 'Assigned' || c.infoReturnedAt) return { label: 'Apply review decision', enabled: true }
  if (c.status === 'Pending Information') return { label: 'Waiting on Site Medic', enabled: false }
  if (c.status === 'Escalated') return { label: 'Open Doctor workspace', enabled: true }
  if (c.status === 'In Progress') return { label: 'Coordinate evacuation', enabled: true }
  return { label: 'Close case', enabled: true } // Resolved
}
