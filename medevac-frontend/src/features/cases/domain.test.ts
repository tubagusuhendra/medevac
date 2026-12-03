import { describe, expect, it } from 'vitest'
import {
  alarmPrimaryAction,
  apply,
  byPriority,
  displayStatus,
  editableBySiteMedic,
  isCritical,
  isSlaBreach,
  slaRemaining,
  workflowOf,
  type Action,
  type CaseState,
  type Result,
  type Status,
} from './domain'

const T0 = Date.parse('2026-12-03T10:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

const base = (over: Partial<CaseState> = {}): CaseState => ({
  status: 'New',
  workflow: 'Assessment Masuk',
  priority: 'P3',
  severity: 'Observasi',
  classification: 'Trauma',
  submitted: false,
  infoReturnedAt: null,
  createdAt: at(0),
  updatedAt: at(0),
  patient: { name: 'Agus' },
  geo: { siteName: 'Platform A' },
  review: { classification: '', priority: '', severity: '', assignedDoctor: '', decision: '', closureNotes: '', reviewNotes: '' },
  clinical: { submitted: false, evacuationRecommendation: '', hospitalReferralRecommendation: '', diagnosisUtama: '' },
  evacuation: { status: 'Belum Dimulai', type: '', hospital: '' },
  ...over,
})
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.message}`)
  return r
}
const err = (r: Result) => (r.ok ? 'ok' : r.code)
const run = (c: CaseState, ...actions: Action[]) => actions.reduce((x, a) => ok(apply(x, a)).next, c)

describe('workflowOf (= Ma)', () => {
  it.each<[Status, CaseState['workflow'], CaseState['workflow']]>([
    ['New', 'Alarm Center Review', 'Assessment Masuk'],
    ['Pending Information', 'Alarm Center Review', 'Assessment Masuk'],
    ['Assigned', 'Assessment Masuk', 'Alarm Center Review'],
    ['Escalated', 'Alarm Center Review', 'Clinical Decision'],
    ['In Progress', 'Clinical Decision', 'Evacuation Coordination'],
    ['In Progress', 'Hospital Handover', 'Hospital Handover'],
    ['Resolved', 'Assessment Masuk', 'Alarm Center Review'],
    ['Resolved', 'Alarm Center Review', 'Alarm Center Review'],
    ['Resolved', 'Evacuation Coordination', 'Hospital Handover'],
    ['Closed', 'Hospital Handover', 'Closed'],
  ])('%s after %s -> %s', (status, prev, expected) => {
    expect(workflowOf(status, prev)).toBe(expected)
  })
})

describe('derived flags', () => {
  it('editableBySiteMedic: draft or Pending Information only', () => {
    expect(editableBySiteMedic({ status: 'New', workflow: 'Assessment Masuk' })).toBe(true)
    expect(editableBySiteMedic({ status: 'Pending Information', workflow: 'Assessment Masuk' })).toBe(true)
    expect(editableBySiteMedic({ status: 'New', workflow: 'Alarm Center Review' })).toBe(false) // submitted
    for (const s of ['Assigned', 'Escalated', 'In Progress', 'Resolved', 'Closed'] as const)
      expect(editableBySiteMedic({ status: s, workflow: 'Alarm Center Review' })).toBe(false)
  })

  it('displayStatus shows Info Returned only for New with the flag', () => {
    expect(displayStatus({ status: 'New', infoReturnedAt: at(5) })).toBe('Info Returned')
    expect(displayStatus({ status: 'New', infoReturnedAt: null })).toBe('New')
    expect(displayStatus({ status: 'Assigned', infoReturnedAt: at(5) })).toBe('Assigned')
  })

  it('isCritical: P1 or Kritis, until the clinical decision is sent', () => {
    expect(isCritical(base({ priority: 'P1' }))).toBe(true)
    expect(isCritical(base({ severity: 'Kritis' }))).toBe(true)
    expect(isCritical(base({ priority: 'P2', severity: 'Observasi' }))).toBe(false)
    expect(isCritical(base({ priority: 'P1', clinical: { ...base().clinical, submitted: true } }))).toBe(false)
  })

  it('SLA: review counts from the last update, the rest from creation', () => {
    const c = base({ createdAt: at(0), updatedAt: at(20) })
    const now = T0 + 40 * 60_000
    expect(slaRemaining(c, 'response', now)).toBe(-10) // 30 - 40
    expect(slaRemaining(c, 'review', now)).toBe(-5) // 15 - (40 - 20)
    expect(slaRemaining(c, 'handover', now)).toBe(80)
  })

  it('isSlaBreach: response/review/decision/evac only, never on a finished case', () => {
    const fresh = base({ createdAt: at(0), updatedAt: at(0) })
    expect(isSlaBreach(fresh, T0 + 10 * 60_000)).toBe(false)
    expect(isSlaBreach(fresh, T0 + 16 * 60_000)).toBe(true) // review 15 passed
    expect(isSlaBreach(base({ status: 'Resolved' }), T0 + 500 * 60_000)).toBe(false)
    expect(isSlaBreach(base({ status: 'Closed' }), T0 + 500 * 60_000)).toBe(false)
    // only handover past its limit can't happen alone (evac 60 < handover 120), so 61 min breaches via evac
    expect(isSlaBreach(base({ updatedAt: at(60) }), T0 + 61 * 60_000)).toBe(true)
  })

  it('byPriority: P1 first, then Kritis first', () => {
    const list = [base({ priority: 'P3' }), base({ priority: 'P1', severity: 'Stabil' }), base({ priority: 'P1', severity: 'Kritis' })]
    expect(list.sort(byPriority).map((c) => `${c.priority}/${c.severity}`)).toEqual(['P1/Kritis', 'P1/Stabil', 'P3/Observasi'])
  })
})

describe('A2–A3 Site Medic', () => {
  it('A2 save draft only while editable', () => {
    expect(ok(apply(base(), { type: 'SAVE_DRAFT' })).log.workLog).toEqual({ type: 'Assessment Update', notes: 'Draft disimpan.' })
    expect(err(apply(base({ status: 'Assigned', workflow: 'Alarm Center Review' }), { type: 'SAVE_DRAFT' }))).toBe('CASE_LOCKED')
  })

  it('A3 needs Nama Karyawan and Nama Lokasi', () => {
    expect(err(apply(base({ patient: { name: ' ' } }), { type: 'SUBMIT_ASSESSMENT' }))).toBe('VALIDATION_ERROR')
    expect(err(apply(base({ geo: { siteName: '' } }), { type: 'SUBMIT_ASSESSMENT' }))).toBe('VALIDATION_ERROR')
  })

  it('A3 first submit: New, workflow AC Review, submitted, audit Update Status', () => {
    const r = ok(apply(base(), { type: 'SUBMIT_ASSESSMENT' }))
    expect(r.next).toMatchObject({ status: 'New', workflow: 'Alarm Center Review', submitted: true, infoReturnedAt: null })
    expect(r.log.timeline).toBe('Assessment dikirim ke Alarm Center')
    expect(r.log.audit).toEqual({ action: 'Update Status', field: 'status', previous: 'New', next: 'New' })
    expect(editableBySiteMedic(r.next)).toBe(false) // locked once sent
  })

  it('A3 from Pending Information: back to New with info returned, audit Resubmit Assessment', () => {
    const r = ok(apply(base({ status: 'Pending Information', submitted: true }), { type: 'SUBMIT_ASSESSMENT' }))
    expect(r.next.status).toBe('New')
    expect(r.next.infoReturnedAt).not.toBeNull()
    expect(displayStatus(r.next)).toBe('Info Returned')
    expect(r.log.audit?.action).toBe('Resubmit Assessment')
    expect(r.log.timeline).toBe('Site Medic mengirim informasi tambahan')
  })
})

describe('A5 claim', () => {
  const sent = () => run(base(), { type: 'SUBMIT_ASSESSMENT' })

  it('New -> Assigned, audit Claim Case', () => {
    const r = ok(apply(sent(), { type: 'CLAIM' }))
    expect(r.next).toMatchObject({ status: 'Assigned', workflow: 'Alarm Center Review' })
    expect(r.log.audit).toEqual({ action: 'Claim Case', field: 'status', previous: 'New', next: 'Assigned' })
  })

  it('info returned: Acknowledge Info Return and the flag is cleared', () => {
    const returned = { ...sent(), infoReturnedAt: at(3) }
    const r = ok(apply(returned, { type: 'CLAIM' }))
    expect(r.next.infoReturnedAt).toBeNull()
    expect(r.log.audit?.action).toBe('Acknowledge Info Return')
    expect(r.log.timeline).toBe('Alarm Center menerima update dari Site Medic')
  })

  it('only from New', () => {
    expect(err(apply(base({ status: 'Assigned' }), { type: 'CLAIM' }))).toBe('INVALID_TRANSITION')
  })
})

describe('A6–A11 Alarm Center decisions', () => {
  const assigned = (over: Partial<CaseState> = {}) =>
    base({ status: 'Assigned', workflow: 'Alarm Center Review', submitted: true, ...over })

  it('A6 save review syncs classification/priority/severity onto the case', () => {
    const c = assigned({ review: { ...base().review, priority: 'P1', severity: 'Kritis', classification: 'Cardiac' } })
    const r = ok(apply(c, { type: 'SAVE_REVIEW' }))
    expect(r.next).toMatchObject({ priority: 'P1', severity: 'Kritis', classification: 'Cardiac' })
    expect(err(apply(base({ status: 'Closed' }), { type: 'SAVE_REVIEW' }))).toBe('INVALID_TRANSITION')
  })

  it('A7 resolve from Assigned, In Progress and Escalated', () => {
    for (const s of ['Assigned', 'In Progress', 'Escalated'] as const) {
      const r = ok(apply(assigned({ status: s }), { type: 'RESOLVE' }))
      expect(r.next).toMatchObject({ status: 'Resolved', workflow: 'Alarm Center Review' })
      expect(r.next.review.decision).toBe('Resolve by Alarm Center')
      expect(r.log.audit?.action).toBe('Alarm Decision')
    }
    expect(err(apply(assigned({ status: 'Pending Information' }), { type: 'RESOLVE' }))).toBe('INVALID_TRANSITION')
  })

  it('A8 request more information -> Pending Information, Site Medic can edit again', () => {
    const r = ok(apply(assigned(), { type: 'REQUEST_INFO' }))
    expect(r.next).toMatchObject({ status: 'Pending Information', workflow: 'Assessment Masuk' })
    expect(editableBySiteMedic(r.next)).toBe(true)
    expect(err(apply(assigned({ status: 'Escalated' }), { type: 'REQUEST_INFO' }))).toBe('INVALID_TRANSITION')
  })

  it('A9 escalate needs an assigned doctor, then moves evacuation to waiting', () => {
    expect(err(apply(assigned(), { type: 'ESCALATE' }))).toBe('DOCTOR_REQUIRED')
    const r = ok(apply(assigned({ review: { ...base().review, assignedDoctor: 'Dr. Andi' } }), { type: 'ESCALATE' }))
    expect(r.next).toMatchObject({ status: 'Escalated', workflow: 'Clinical Decision' })
    expect(r.next.evacuation.status).toBe('Menunggu Keputusan Klinis')
    expect(r.log.timeline).toBe('Case dieskalasi ke Dr. Andi')
  })

  it('A9 keeps an evacuation that already started', () => {
    const c = assigned({ review: { ...base().review, assignedDoctor: 'Dr. Andi' }, evacuation: { status: 'Aset Ditugaskan', type: '', hospital: '' } })
    expect(ok(apply(c, { type: 'ESCALATE' })).next.evacuation.status).toBe('Aset Ditugaskan')
  })

  it('A10 proceed to evacuation: In Progress, evacuation requested only from the early states', () => {
    const r = ok(apply(assigned(), { type: 'PROCEED_EVACUATION' }))
    expect(r.next).toMatchObject({ status: 'In Progress', workflow: 'Evacuation Coordination' })
    expect(r.next.evacuation.status).toBe('Evakuasi Diminta')
    const moving = assigned({ status: 'In Progress', evacuation: { status: 'Dalam Perjalanan', type: '', hospital: '' } })
    expect(ok(apply(moving, { type: 'PROCEED_EVACUATION' })).next.evacuation.status).toBe('Dalam Perjalanan')
  })

  it('A11 close only from Resolved, with closure notes', () => {
    expect(err(apply(assigned(), { type: 'CLOSE' }))).toBe('INVALID_TRANSITION')
    const resolved = assigned({ status: 'Resolved' })
    expect(err(apply(resolved, { type: 'CLOSE' }))).toBe('REASON_REQUIRED')
    const r = ok(apply({ ...resolved, review: { ...resolved.review, closureNotes: 'Pulih' } }, { type: 'CLOSE' }))
    expect(r.next).toMatchObject({ status: 'Closed', workflow: 'Closed' })
    expect(r.log.workLog).toEqual({ type: 'Closure', notes: 'Pulih' })
    expect(r.log.audit?.action).toBe('Close Case')
  })
})

describe('A13 doctor submits', () => {
  const escalated = (over: Partial<CaseState['clinical']> = {}) =>
    base({ status: 'Escalated', workflow: 'Clinical Decision', submitted: true, evacuation: { status: 'Menunggu Keputusan Klinis', type: '', hospital: '' }, clinical: { ...base().clinical, diagnosisUtama: 'Fraktur', ...over } })

  it('-> In Progress, evacuation requested when recommended', () => {
    const r = ok(apply(escalated({ evacuationRecommendation: 'Segera' }), { type: 'SUBMIT_CLINICAL', doctor: 'Dr. Andi' }))
    expect(r.next).toMatchObject({ status: 'In Progress', workflow: 'Evacuation Coordination' })
    expect(r.next.clinical.submitted).toBe(true)
    expect(r.next.evacuation.status).toBe('Evakuasi Diminta')
    expect(r.log.timeline).toBe('Clinical Decision dikirim oleh Dr. Andi')
    expect(r.log.workLog?.notes).toBe('Diagnosis: Fraktur')
    expect(isCritical({ ...r.next, priority: 'P1' })).toBe(false) // no longer critical once decided
  })

  it('without an evacuation recommendation the evacuation status is unchanged', () => {
    const r = ok(apply(escalated(), { type: 'SUBMIT_CLINICAL', doctor: 'Dr. Andi' }))
    expect(r.next.evacuation.status).toBe('Menunggu Keputusan Klinis')
  })

  it('only once', () => {
    const done = run(escalated(), { type: 'SUBMIT_CLINICAL', doctor: 'Dr. Andi' })
    expect(err(apply(done, { type: 'SUBMIT_CLINICAL', doctor: 'Dr. Andi' }))).toBe('INVALID_TRANSITION')
  })
})

describe('A14–A16 evacuation', () => {
  const inProgress = () => base({ status: 'In Progress', workflow: 'Evacuation Coordination', submitted: true, evacuation: { status: 'Evakuasi Diminta', type: '', hospital: 'RS Pertamina' } })

  it('A14 sets the type, not on a closed case', () => {
    expect(ok(apply(inProgress(), { type: 'REQUEST_EVAC_TYPE', evacType: 'Helikopter' })).next.evacuation.type).toBe('Helikopter')
    expect(err(apply(base({ status: 'Closed' }), { type: 'REQUEST_EVAC_TYPE', evacType: 'Ambulans' }))).toBe('INVALID_TRANSITION')
  })

  it('A15 pickup or arrival moves an In Progress case to Hospital Handover', () => {
    const r = ok(apply(inProgress(), { type: 'UPDATE_EVACUATION', evacStatus: 'Pasien Dijemput' }))
    expect(r.next.workflow).toBe('Hospital Handover')
    expect(r.log.audit).toEqual({ action: 'Update Evacuation', field: 'evacuation.status', previous: 'Evakuasi Diminta', next: 'Pasien Dijemput' })
    expect(ok(apply(inProgress(), { type: 'UPDATE_EVACUATION', evacStatus: 'Aset Ditugaskan' })).next.workflow).toBe('Evacuation Coordination')
    // not In Progress (e.g. Escalated): status recorded, workflow unchanged
    const esc = base({ status: 'Escalated', workflow: 'Clinical Decision' })
    expect(ok(apply(esc, { type: 'UPDATE_EVACUATION', evacStatus: 'Pasien Dijemput' })).next.workflow).toBe('Clinical Decision')
  })

  it('A15 then In Progress keeps Hospital Handover (workflowOf prev rule)', () => {
    const atHospital = run(inProgress(), { type: 'UPDATE_EVACUATION', evacStatus: 'Tiba di Rumah Sakit' })
    expect(workflowOf('In Progress', atHospital.workflow)).toBe('Hospital Handover')
  })

  it('A16 handover: Resolved, Serah Terima Selesai, only from In Progress', () => {
    const r = ok(apply(inProgress(), { type: 'CONFIRM_HANDOVER' }))
    expect(r.next).toMatchObject({ status: 'Resolved', workflow: 'Hospital Handover' })
    expect(r.next.evacuation.status).toBe('Serah Terima Selesai')
    expect(r.log.workLog?.notes).toBe('Pasien diserahterimakan ke RS Pertamina')
    expect(err(apply(base({ status: 'Escalated' }), { type: 'CONFIRM_HANDOVER' }))).toBe('INVALID_TRANSITION')
  })
})

describe('full path (HANDOFF §8.9) on the pure rules', () => {
  it('draft -> submit -> claim -> request info -> resubmit -> claim -> escalate -> doctor -> pickup -> handover -> close', () => {
    let c = base()
    c = run(c, { type: 'SUBMIT_ASSESSMENT' }, { type: 'CLAIM' }, { type: 'REQUEST_INFO' })
    expect(c.status).toBe('Pending Information')
    c = run(c, { type: 'SUBMIT_ASSESSMENT' })
    expect(displayStatus(c)).toBe('Info Returned')
    c = run(c, { type: 'CLAIM' })
    expect(err(apply(c, { type: 'ESCALATE' }))).toBe('DOCTOR_REQUIRED')
    c = run({ ...c, review: { ...c.review, assignedDoctor: 'Dr. Andi' } }, { type: 'ESCALATE' })
    c = run({ ...c, clinical: { ...c.clinical, evacuationRecommendation: 'Segera' } }, { type: 'SUBMIT_CLINICAL', doctor: 'Dr. Andi' })
    expect(c.evacuation.status).toBe('Evakuasi Diminta')
    c = run(c, { type: 'UPDATE_EVACUATION', evacStatus: 'Pasien Dijemput' }, { type: 'CONFIRM_HANDOVER' })
    expect(c).toMatchObject({ status: 'Resolved', workflow: 'Hospital Handover' })
    c = run({ ...c, review: { ...c.review, closureNotes: 'Selesai' } }, { type: 'CLOSE' })
    expect(c).toMatchObject({ status: 'Closed', workflow: 'Closed' })
  })
})

describe('Alarm Center main button', () => {
  it.each<[Partial<CaseState>, string, boolean]>([
    [{ status: 'New' }, 'Start review (claim)', true],
    [{ status: 'New', infoReturnedAt: at(1) }, 'Start review (claim)', true],
    [{ status: 'Assigned' }, 'Apply review decision', true],
    [{ status: 'Pending Information' }, 'Waiting on Site Medic', false],
    [{ status: 'Escalated' }, 'Open Doctor workspace', true],
    [{ status: 'In Progress' }, 'Coordinate evacuation', true],
    [{ status: 'Resolved' }, 'Close case', true],
    [{ status: 'Closed' }, 'Case closed', false],
  ])('%o -> %s', (over, label, enabled) => {
    expect(alarmPrimaryAction(base(over))).toEqual({ label, enabled })
  })
})
