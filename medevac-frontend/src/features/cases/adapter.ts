/**
 * API codes (English, `CaseDetailOut`) -> web labels used by `domain.ts` and the badges.
 * One direction only: actions go back to the API as codes, never as labels.
 */
import type { components } from '../../api/schema'
import type { Severity, Workflow } from '../../components/tokens'
import type { CaseState, EvacStatus, EvacType, Status } from './domain'

type Detail = components['schemas']['CaseDetailOut']

export const STATUS_WEB: Record<Detail['operational_status'], Status> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  PENDING_INFORMATION: 'Pending Information',
  ESCALATED: 'Escalated',
  IN_PROGRESS: 'In Progress',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
}
export const WORKFLOW_WEB: Record<Detail['workflow'], Workflow> = {
  ASSESSMENT: 'Assessment Masuk',
  ALARM_REVIEW: 'Alarm Center Review',
  CLINICAL_DECISION: 'Clinical Decision',
  EVACUATION: 'Evacuation Coordination',
  HOSPITAL_HANDOVER: 'Hospital Handover',
  CLOSED: 'Closed',
}
export const SEVERITY_WEB: Record<Detail['severity_code'], Severity> = {
  CRITICAL: 'Kritis',
  OBSERVATION: 'Observasi',
  STABLE: 'Stabil',
}
export const EVAC_STATUS_WEB: Record<Detail['evacuation_status'], EvacStatus> = {
  NOT_STARTED: 'Belum Dimulai',
  AWAITING_CLINICAL_DECISION: 'Menunggu Keputusan Klinis',
  REQUESTED: 'Evakuasi Diminta',
  ASSET_ASSIGNED: 'Aset Ditugaskan',
  EN_ROUTE: 'Dalam Perjalanan',
  PATIENT_PICKED_UP: 'Pasien Dijemput',
  ARRIVED_AT_HOSPITAL: 'Tiba di Rumah Sakit',
  HANDOVER_COMPLETED: 'Serah Terima Selesai',
}
export const EVAC_TYPE_WEB: Record<'AMBULANCE' | 'HELICOPTER' | 'MARINE_VESSEL', EvacType> = {
  AMBULANCE: 'Ambulans',
  HELICOPTER: 'Helikopter',
  MARINE_VESSEL: 'Marine Vessel',
}

/** `doctorName`: display name of `review.assigned_doctor_id` (the API returns only the id). */
export function fromApi(d: Detail, doctorName = ''): CaseState {
  const r = d.review ?? {}
  const cl = d.clinical ?? {}
  const ev = d.evacuation ?? {}
  return {
    status: STATUS_WEB[d.operational_status],
    workflow: WORKFLOW_WEB[d.workflow],
    priority: d.priority_code,
    severity: SEVERITY_WEB[d.severity_code],
    classification: d.classification_code,
    submitted: d.submitted_at != null,
    infoReturnedAt: d.info_returned_at ?? null,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    patient: { name: d.patient?.name ?? '' },
    geo: { siteName: d.geo?.site_name ?? '' },
    review: {
      classification: r.classification ?? '',
      priority: r.priority ?? '',
      severity: r.severity ? SEVERITY_WEB[r.severity] : '',
      assignedDoctor: r.assigned_doctor_id ? doctorName || r.assigned_doctor_id : '',
      decision: r.decision ?? '',
      closureNotes: r.closure_notes ?? '',
      reviewNotes: r.review_notes ?? '',
    },
    clinical: {
      submitted: d.clinical_submitted_at != null,
      evacuationRecommendation: cl.evacuation_recommendation ?? '',
      hospitalReferralRecommendation: cl.hospital_referral_recommendation ?? '',
      diagnosisUtama: cl.diagnosis_primary ?? '',
    },
    evacuation: {
      status: EVAC_STATUS_WEB[d.evacuation_status],
      type: ev.type ? EVAC_TYPE_WEB[ev.type] : '',
      hospital: ev.hospital ?? '',
    },
  }
}
