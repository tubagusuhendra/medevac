import { describe, expect, it } from 'vitest'
import type { CaseDetail } from './api'
import { fromApi } from './adapter'
import { apply, displayStatus, editableBySiteMedic } from './domain'

const detail = (over: Partial<CaseDetail> = {}): CaseDetail =>
  ({
    id: 'c1',
    case_no: 'MED-2026-000001',
    source: 'SITE_MEDIC',
    vessel: null,
    operational_status: 'NEW',
    workflow: 'ASSESSMENT',
    priority_code: 'P3',
    severity_code: 'OBSERVATION',
    classification_code: 'TRAUMA',
    evacuation_status: 'NOT_STARTED',
    patient_name: null,
    site_name: null,
    pic: null,
    creator: { id: 'u1', full_name: '[SM]' },
    related_case_id: null,
    submitted_at: null,
    info_returned_at: null,
    clinical_submitted_at: null,
    reported_at: null,
    closed_at: null,
    created_at: '2026-12-04T00:00:00Z',
    updated_at: '2026-12-04T00:00:00Z',
    doctor: null,
    position: null,
    patient: { name: '[Pasien]' },
    geo: { site_name: '[Alpha]' },
    review: {},
    clinical: {},
    evacuation: {},
    ...over,
  }) as CaseDetail

describe('fromApi', () => {
  it('maps a draft to the web labels the domain rules read', () => {
    const c = fromApi(detail())
    expect(c).toMatchObject({ status: 'New', workflow: 'Assessment Masuk', severity: 'Observasi', submitted: false })
    expect(editableBySiteMedic(c)).toBe(true)
    expect(apply(c, { type: 'SUBMIT_ASSESSMENT' }).ok).toBe(true)
  })

  it('info returned, review, clinical and evacuation values come through', () => {
    const c = fromApi(
      detail({
        info_returned_at: '2026-12-04T01:00:00Z',
        submitted_at: '2026-12-04T00:10:00Z',
        workflow: 'ALARM_REVIEW',
        review: { assigned_doctor_id: 'd1', severity: 'CRITICAL', closure_notes: 'x' },
        clinical: { diagnosis_primary: 'Fraktur', evacuation_recommendation: 'Heli' },
        evacuation: { type: 'HELICOPTER', hospital: '[RS 1]' },
        evacuation_status: 'PATIENT_PICKED_UP',
      }),
      'dr. Andi',
    )
    expect(displayStatus(c)).toBe('Info Returned')
    expect(c.review).toMatchObject({ assignedDoctor: 'dr. Andi', severity: 'Kritis', closureNotes: 'x' })
    expect(c.clinical).toMatchObject({ diagnosisUtama: 'Fraktur', evacuationRecommendation: 'Heli', submitted: false })
    expect(c.evacuation).toEqual({ status: 'Pasien Dijemput', type: 'Helikopter', hospital: '[RS 1]' })
  })

  it('viewer detail (sections null) does not crash', () => {
    const c = fromApi(detail({ patient: null, geo: null, review: null, clinical: null, evacuation: null }))
    expect(c.patient.name).toBe('')
  })
})

describe('SUBMIT_CLINICAL follows the backend', () => {
  it('is rejected unless the case is Escalated', () => {
    const c = fromApi(detail({ operational_status: 'ASSIGNED', workflow: 'ALARM_REVIEW', submitted_at: '2026-12-04T00:10:00Z' }))
    const r = apply(c, { type: 'SUBMIT_CLINICAL', doctor: 'dr. Andi' })
    expect(r.ok ? '' : r.code).toBe('INVALID_TRANSITION')
  })
})
