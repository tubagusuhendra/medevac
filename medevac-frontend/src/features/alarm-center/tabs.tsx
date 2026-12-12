import { useEffect, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { DataTable } from '../../components/DataTable'
import { ErrorNotice } from '../../components/ErrorNotice'
import { FormGrid, type FieldDef } from '../../components/FormGrid'
import { KvCard } from '../../components/KvCard'
import { LocationMap } from '../../components/LocationMap'
import { PRIORITY } from '../../components/tokens'
import { pushToast } from '../../lib/toast'
import { roleLabel } from '../auth/labels'
import { EVAC_STATUS_WEB, EVAC_TYPE_WEB, SEVERITY_WEB, STATUS_WEB } from '../cases/adapter'
import {
  useCaseAction,
  useCaseAudit,
  useCaseEvents,
  useCases,
  useFacilities,
  useOnDuty,
  useRefCodes,
  useUpdateCase,
  type CaseActionIn,
  type CaseDetail,
  type CaseUpdateIn,
} from '../cases/api'
import { displayStatus, isCritical, type CaseState } from '../cases/domain'
import { formatTime } from '../cases/labels'
import { WorkLogPanel } from '../cases/WorkLogPanel'
import { Attachments } from '../cases/Attachments'
import { HistoryTab } from '../cases/HistoryTab'
import { VitalChart } from '../cases/VitalChart'
import { MonitorVitals, VitalRecordingPanel } from '../cases/VitalRecordingPanel'
import { useAuth } from '../auth/AuthProvider'

export const TABS = [
  'Summary',
  'Assessment',
  'Alarm Center Review',
  'Clinical Decision',
  'Evacuation & Referral',
  'Medical Work Log',
  'Riwayat',
  'Timeline',
  'Audit Trail',
  'Final Report',
  'Executive View',
] as const
export type Tab = (typeof TABS)[number]

type Props = { detail: CaseDetail; state: CaseState; now: number }

const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg border px-4 text-sm font-semibold disabled:opacity-50'
const btnPrimary = `${btn} border-primary bg-primary text-white hover:bg-primary-hover`
const btnGhost = `${btn} border-input-line bg-white text-text hover:border-primary`
const btnDanger = `${btn} border-[#F3B4B4] bg-white text-red-text`
const yesNo = (b?: boolean | null, detail?: string | null) => (b == null ? '' : b ? `Ya · ${detail ?? ''}` : 'Tidak')
const s = (v: unknown) => (v == null ? '' : String(v))

function useLabels() {
  const classes = useRefCodes('CASE_CLASSIFICATION')
  const companies = useRefCodes('COMPANY')
  const facilities = useRefCodes('SITE_FACILITY_TYPE')
  const sources = useRefCodes('LOCATION_SOURCE')
  const of = (q: typeof classes) => (code?: string | null) => (code ? (q.data?.find((r) => r.code === code)?.label ?? code) : '')
  return { classes, cls: of(classes), company: of(companies), facility: of(facilities), source: of(sources) }
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">{children}</div>
}

// ---------------------------------------------------------------- 1 Summary, 2 Assessment

function Summary({ detail: d, state: c }: Props) {
  const l = useLabels()
  return (
    <Grid>
      <KvCard
        title="Emergency Case Information"
        rows={[
          ['Case Number', d.case_no],
          ['Patient', `${s(d.patient?.name) || '—'} · ${s(d.patient?.employee_id) || '—'}`],
          ['Location', `${s(d.geo?.site_name) || '—'} · ${l.facility(d.geo?.facility_type) || '—'}`],
          ['Priority', PRIORITY[c.priority].label],
          ['Severity', c.severity],
          ['Classification', l.cls(d.classification_code)],
          ['Status', displayStatus(c)],
          ['Assigned Doctor', d.doctor?.full_name],
          ['Created', formatTime(d.created_at)],
          ['Updated', formatTime(d.updated_at)],
        ]}
      />
      <KvCard
        title="Incident Metadata"
        rows={[
          ['Source', d.source === 'SITE_MEDIC' ? 'Site Medic' : 'Alarm Center'],
          ['Channel', d.source === 'SITE_MEDIC' ? 'MEDSA Web (Site Medic)' : 'Telepon / Radio'],
          ['Location Source', l.source(d.geo?.source)],
          ['Owner', d.pic?.full_name ?? 'Alarm Center'],
          ['Assigned Team', d.doctor ? 'Doctor + Alarm Center' : 'Alarm Center'],
          ['Current Status', displayStatus(c)],
          ['Medical Workflow', c.workflow],
          ['Evacuation', c.evacuation.status],
          ['Hospital', d.evacuation?.hospital],
        ]}
      />
    </Grid>
  )
}

/** Assessment from Site Medic, read-only (shared with the Doctor workspace). */
/** `vitals` false: the caller shows the recording panel and chart elsewhere (doctor Vital tab). */
export function AssessmentView({ detail: d, vitals = true }: { detail: CaseDetail; vitals?: boolean }) {
  const l = useLabels()
  const { session } = useAuth()
  // Alarm Center adds files after claiming, until Closed (same rule as the API); others read only.
  const canUpload = session?.context?.role_code === 'ALARM_CENTER' && !['NEW', 'CLOSED'].includes(d.operational_status)
  const p = d.patient ?? {}
  const g = d.geo ?? {}
  const f = d.field_situation ?? {}
  const v = d.vital ?? {}
  return (
    <div className="flex flex-col gap-4">
      {vitals && (
        <>
          <VitalRecordingPanel caseId={d.id} doctorStatus={d.doctor?.status} closed={d.operational_status === 'CLOSED'} />
          <MonitorVitals caseId={d.id} siteMedic={false} />
          <VitalChart caseId={d.id} openedAt={d.created_at} />
        </>
      )}
      <div className={`${card} grid grid-cols-3 gap-2 text-sm md:grid-cols-6`}>
        {(['hr', 'bp', 'spo2', 'rr', 'temp'] as const).map((k) => (
          <p key={k}>
            <span className="label-caps block">{k.toUpperCase()}</span>
            <b>{s(v[k]) || '—'}</b>
          </p>
        ))}
        <p className="col-span-full text-xs text-label">EKG: {(v.ekg ?? []).map((e, i) => `Ch${i + 1}: ${e || '—'}`).join(' · ') || '—'}</p>
      </div>
      <Grid>
        <KvCard
          title="Patient / SAMPLE History"
          rows={[
            ['Nama', p.name],
            ['NIP', p.employee_id],
            ['Company', l.company(p.company)],
            ['Usia', s(p.age)],
            ['Allergies', yesNo(p.has_allergies, p.allergies)],
            ['Medications', yesNo(p.has_medications, p.medications)],
            ['Past History', p.past_history],
            ['Last Meal', p.last_meal],
            ['Events', p.events],
          ]}
        />
        <KvCard
          title="GPS Location"
          rows={[
            ['Site', g.site_name],
            ['Fasilitas', l.facility(g.facility_type)],
            ['Latitude', s(g.lat)],
            ['Longitude', s(g.lng)],
            ['Accuracy', g.accuracy_m == null ? '' : `${g.accuracy_m} m`],
            ['Source', l.source(g.source)],
            ['Timestamp', g.measured_at ? formatTime(g.measured_at) : ''],
          ]}
        />
        <KvCard
          title="Field Situation"
          rows={[
            ['Waktu Kejadian', f.incident_at ? formatTime(f.incident_at) : ''],
            ['Kondisi Lapangan', f.condition],
            ['Kronologi', f.chronology],
            ['Risiko Lingkungan', f.env_risk],
            ['Akses Evakuasi', f.evac_access],
          ]}
        />
        <section className={card} aria-labelledby="att-title">
          <h3 id="att-title" className="mb-3 font-semibold">
            Attachments
          </h3>
          <Attachments caseId={d.id} editable={canUpload} />
        </section>
      </Grid>
      <section className={card} aria-labelledby="assessment-map-title">
        <h3 id="assessment-map-title" className="mb-3 font-semibold">
          Peta Lokasi
        </h3>
        <GeoCheck detail={d} />
        <LocationMap lat={g.lat ?? null} lng={g.lng ?? null} accuracyM={g.accuracy_m} />
      </section>
    </div>
  )
}

// ---------------------------------------------------------------- 3 Alarm Center Review

type ReviewForm = {
  classification: string
  priority: string
  severity: string
  case_type: string
  assigned_doctor_id: string
  decision: string
  review_notes: string
  escalation_reason: string
  notes_for_doctor: string
  notes_for_site_medic: string
  closure_notes: string
}
const reviewForm = (d: CaseDetail): ReviewForm => {
  const r = d.review ?? {}
  return {
    classification: s(r.classification || d.classification_code),
    priority: s(r.priority || d.priority_code),
    severity: s(r.severity || d.severity_code),
    case_type: s(r.case_type),
    assigned_doctor_id: s(r.assigned_doctor_id || d.doctor?.doctor_id),
    decision: s(r.decision),
    review_notes: s(r.review_notes),
    escalation_reason: s(r.escalation_reason),
    notes_for_doctor: s(r.notes_for_doctor),
    notes_for_site_medic: s(r.notes_for_site_medic),
    closure_notes: s(r.closure_notes),
  }
}
const toReview = (f: ReviewForm): NonNullable<CaseUpdateIn['review']> => {
  const n = (v: string) => v.trim() || null
  return {
    classification: n(f.classification),
    priority: (n(f.priority) as 'P1' | null) ?? null,
    severity: (n(f.severity) as 'CRITICAL' | null) ?? null,
    case_type: n(f.case_type),
    assigned_doctor_id: n(f.assigned_doctor_id),
    review_notes: n(f.review_notes),
    escalation_reason: n(f.escalation_reason),
    notes_for_doctor: n(f.notes_for_doctor),
    notes_for_site_medic: n(f.notes_for_site_medic),
    closure_notes: n(f.closure_notes),
  }
}

function Review({ detail: d, state: c }: Props) {
  const l = useLabels()
  const doctors = useOnDuty(d.vessel?.id, true)
  const update = useUpdateCase()
  const act = useCaseAction()
  const { register, handleSubmit, reset, getValues } = useForm<ReviewForm>({ defaultValues: reviewForm(d) })
  // Follow the server copy (poll, other users) without wiping unsent edits; after a save the form
  // is reset to what was sent, so it is clean and follows the server again.
  useEffect(() => reset(reviewForm(d), { keepDirtyValues: true }), [d, reset])

  const ro = c.status === 'New' || c.status === 'Closed'
  const canDecide = c.status === 'Assigned' || c.status === 'In Progress'
  const busy = update.isPending || act.isPending
  const fields: FieldDef<ReviewForm>[] = [
    { name: 'classification', label: 'Classification', kind: 'select', options: (l.classes.data ?? []).map((r) => ({ value: r.code, label: r.label })) },
    { name: 'priority', label: 'Priority', kind: 'select', options: (['P1', 'P2', 'P3', 'P4'] as const).map((p) => ({ value: p, label: p })) },
    { name: 'severity', label: 'Severity', kind: 'select', options: Object.entries(SEVERITY_WEB).map(([value, label]) => ({ value, label })) },
    { name: 'case_type', label: 'Case Type' },
    {
      name: 'assigned_doctor_id',
      label: 'Assigned Doctor',
      kind: 'select',
      placeholder: 'Pilih dokter...',
      options: (doctors.data ?? []).map((o) => ({ value: o.id, label: `${o.full_name} (${o.duty_type === 'MAIN' ? 'utama' : 'cadangan'}${o.busy ? ', sibuk' : ''})` })),
    },
    {
      name: 'decision',
      label: 'Alarm Center Decision',
      kind: 'select',
      options: [
        { value: 'RESOLVE_BY_ALARM_CENTER', label: 'Resolve by Alarm Center' },
        { value: 'REQUEST_MORE_INFORMATION', label: 'Request More Information' },
        { value: 'ESCALATE_TO_DOCTOR', label: 'Escalate to Specialist Doctor' },
        { value: 'PROCEED_TO_EVACUATION', label: 'Proceed to Evacuation Coordination' },
      ],
    },
    { name: 'review_notes', label: 'Review Notes', kind: 'textarea', wide: true },
    { name: 'escalation_reason', label: 'Escalation Reason', kind: 'textarea', wide: true },
    { name: 'notes_for_doctor', label: 'Notes for Doctor', kind: 'textarea' },
    { name: 'notes_for_site_medic', label: 'Notes for Site Medic', kind: 'textarea' },
    { name: 'closure_notes', label: 'Closure Notes', kind: 'textarea', wide: true },
  ]

  /** Save the review first (decision values must be on the case), then run the action. */
  const decide = (body: CaseActionIn, done: string) =>
    handleSubmit((f) =>
      update.mutate(
        { caseId: d.id, body: { review: toReview(f) } },
        { onSuccess: () => act.mutate({ caseId: d.id, body }, { onSuccess: () => (reset(f), pushToast(done)) }) },
      ),
    )()

  function escalate() {
    const doctor = getValues('assigned_doctor_id')
    if (!doctor) return pushToast('Pilih dokter di field Assigned Doctor sebelum Escalate.')
    decide({ action: 'ESCALATE', doctor_id: doctor }, 'Case dieskalasi ke dokter.')
  }
  function close() {
    const notes = getValues('closure_notes').trim()
    if (!notes) return pushToast('Isi Closure Notes sebelum menutup case.')
    decide({ action: 'CLOSE', reason: notes }, 'Case ditutup.')
  }

  return (
    <section className={card} aria-labelledby="rv-title">
      <h3 id="rv-title" className="mb-3 font-semibold">
        Alarm Center Review
      </h3>
      <FormGrid fields={fields} register={register} disabled={ro} columns={3} idPrefix="rv" />
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={ro || busy}
          onClick={handleSubmit((f) => update.mutate({ caseId: d.id, body: { review: toReview(f) } }, { onSuccess: () => (reset(f), pushToast('Review tersimpan.')) }))}
          className={btnGhost}
        >
          Save Review
        </button>
        <button type="button" disabled={!(canDecide || c.status === 'Escalated') || busy} onClick={() => decide({ action: 'RESOLVE' }, 'Keputusan diterapkan: Resolve by Alarm Center')} className={btnGhost}>
          Resolve by Alarm Center
        </button>
        <button type="button" disabled={!canDecide || busy} onClick={() => decide({ action: 'REQUEST_INFO' }, 'Keputusan diterapkan: Request More Information')} className={btnGhost}>
          Request More Information
        </button>
        <button type="button" disabled={!canDecide || busy} onClick={escalate} className={btnGhost}>
          Escalate to Doctor
        </button>
        <button type="button" disabled={!canDecide || busy} onClick={() => decide({ action: 'PROCEED_EVACUATION' }, 'Keputusan diterapkan: Proceed to Evacuation Coordination')} className={btnGhost}>
          Proceed to Evacuation
        </button>
        <button type="button" disabled={c.status !== 'Resolved' || busy} onClick={close} className={btnDanger}>
          Close Case
        </button>
      </div>
      <p className="mt-3 text-xs text-label">
        {c.status === 'New'
          ? 'Klik "Start review (claim)" untuk mengambil case sebelum review.'
          : 'Pilih dokter di field Assigned Doctor sebelum Escalate. Serah terima RS ada di tab Evacuation. Telemedicine belum tersedia di versi ini.'}
      </p>
      <ErrorNotice error={update.error ?? act.error} />
    </section>
  )
}

// ---------------------------------------------------------------- 4 Clinical Decision (read-only)

export function ClinicalView({ detail: d }: { detail: CaseDetail }) {
  const cl = d.clinical ?? {}
  return (
    <Grid>
      <KvCard
        title="Diagnosis"
        rows={[
          ['Diagnosis Utama', cl.diagnosis_primary],
          ['Diagnosis Banding', cl.diagnosis_differential],
          ['Risk Level', cl.risk_level],
          ['Emergency Classification', cl.emergency_classification],
          ['Clinical Notes', cl.clinical_notes],
          ['Remote Examination', cl.remote_exam],
        ]}
      />
      <KvCard
        title="Instruksi dan rekomendasi"
        rows={[
          ['Medication', cl.medication_instruction],
          ['Dose', cl.dose],
          ['Administration', cl.administration_method],
          ['Drug Safety', cl.drug_safety_notes],
          ['Execution', cl.execution_instruction],
          ['Monitoring', cl.monitoring_instruction],
          ['Stabilization', cl.stabilization_instruction],
          ['Evacuation Recommendation', cl.evacuation_recommendation],
          ['Hospital Referral', cl.hospital_referral_recommendation],
          ['Priority Notes', cl.priority_notes],
        ]}
      />
    </Grid>
  )
}

function Clinical({ detail: d, state: c }: Props) {
  if (!c.clinical.submitted)
    return <p className={`${card} text-sm text-label`}>{c.status === 'Escalated' ? `Menunggu keputusan dari ${d.doctor?.full_name ?? 'dokter'}.` : 'Clinical Decision belum diperlukan.'}</p>
  return <ClinicalView detail={d} />
}

// ---------------------------------------------------------------- 5 Evacuation & Referral

type EvacForm = { status: string; type: string; from_location: string; to_location: string; hospital: string; hospital_contact: string; eta: string; pic: string; notes: string }
const evacForm = (d: CaseDetail): EvacForm => {
  const e = d.evacuation ?? {}
  return { status: d.evacuation_status, type: s(e.type), from_location: s(e.from_location), to_location: s(e.to_location), hospital: s(e.hospital), hospital_contact: s(e.hospital_contact), eta: s(e.eta), pic: s(e.pic), notes: s(e.notes) }
}
const toEvac = (f: EvacForm): NonNullable<CaseUpdateIn['evacuation']> => {
  const n = (v: string) => v.trim() || null
  return {
    type: (n(f.type) as 'AMBULANCE' | null) ?? null,
    from_location: n(f.from_location),
    to_location: n(f.to_location),
    hospital: n(f.hospital),
    hospital_contact: n(f.hospital_contact),
    eta: n(f.eta),
    pic: n(f.pic),
    notes: n(f.notes),
  }
}

function Evacuation({ detail: d, state: c }: Props) {
  const hospitals = useFacilities()
  const update = useUpdateCase()
  const act = useCaseAction()
  const { register, handleSubmit, reset, setValue } = useForm<EvacForm>({ defaultValues: evacForm(d) })
  useEffect(() => reset(evacForm(d), { keepDirtyValues: true }), [d, reset])
  const ro = c.status === 'Closed' || c.status === 'New'
  const busy = update.isPending || act.isPending
  const fields: FieldDef<EvacForm>[] = [
    { name: 'status', label: 'Evacuation Status', kind: 'select', options: Object.entries(EVAC_STATUS_WEB).map(([value, label]) => ({ value, label })) },
    { name: 'type', label: 'Evacuation Type', kind: 'select', options: Object.entries(EVAC_TYPE_WEB).map(([value, label]) => ({ value, label })) },
    { name: 'from_location', label: 'Evacuation From' },
    { name: 'to_location', label: 'Evacuation To' },
    { name: 'hospital', label: 'Hospital Destination', kind: 'select', placeholder: 'Pilih rumah sakit...', options: (hospitals.data ?? []).map((h) => ({ value: h.name, label: h.name })) },
    { name: 'hospital_contact', label: 'Hospital Contact' },
    { name: 'eta', label: 'ETA' },
    { name: 'pic', label: 'Evacuation PIC' },
    { name: 'notes', label: 'Coordination Notes', kind: 'textarea', wide: true },
  ]
  const request = (type: keyof typeof EVAC_TYPE_WEB) => {
    setValue('type', type)
    handleSubmit((f) => update.mutate({ caseId: d.id, body: { evacuation: toEvac(f) } }, { onSuccess: () => (reset({ ...f, status: d.evacuation_status }), setValue('status', f.status, { shouldDirty: f.status !== d.evacuation_status }), pushToast(`Request ${EVAC_TYPE_WEB[type]} dicatat.`)) }))()
  }
  const updateStatus = handleSubmit((f) =>
    update.mutate(
      { caseId: d.id, body: { evacuation: toEvac(f) } },
      {
        onSuccess: () =>
          act.mutate(
            { caseId: d.id, body: { action: 'UPDATE_EVACUATION', evacuation_status: f.status as CaseDetail['evacuation_status'] } },
            { onSuccess: () => (reset(f), pushToast('Evakuasi diperbarui.')) },
          ),
      },
    ),
  )
  return (
    <Grid>
      <section className={card} aria-labelledby="ev-title">
        <h3 id="ev-title" className="mb-3 font-semibold">
          Evacuation Coordination
        </h3>
        <FormGrid fields={fields} register={register} disabled={ro} idPrefix="ev" />
        <div className="mt-4 flex flex-wrap gap-2">
          {(Object.keys(EVAC_TYPE_WEB) as (keyof typeof EVAC_TYPE_WEB)[]).map((t) => (
            <button key={t} type="button" disabled={ro || busy} onClick={() => request(t)} className={btnGhost}>
              Request {EVAC_TYPE_WEB[t]}
            </button>
          ))}
          <button type="button" disabled={ro || busy} onClick={updateStatus} className={btnPrimary}>
            Update Evacuation Status
          </button>
          <button
            type="button"
            disabled={c.status !== 'In Progress' || busy}
            onClick={() => act.mutate({ caseId: d.id, body: { action: 'CONFIRM_HANDOVER' } }, { onSuccess: () => pushToast('Serah terima RS dikonfirmasi.') })}
            className={btnGhost}
          >
            Confirm Hospital Handover
          </button>
        </div>
        <ErrorNotice error={update.error ?? act.error} />
      </section>
      <section className={card} aria-labelledby="map-title">
        <h3 id="map-title" className="mb-3 font-semibold">
          Peta Lokasi Pasien
        </h3>
        <GeoCheck detail={d} />
        <LocationMap lat={d.geo?.lat ?? null} lng={d.geo?.lng ?? null} accuracyM={d.geo?.accuracy_m} />
      </section>
    </Grid>
  )
}

/** GEO-50: case location vs the vessel's last position. A flag for the operator, never a block. */
function GeoCheck({ detail: d }: { detail: CaseDetail }) {
  const g = d.geo_check
  if (!g) return null
  const weak = g.source === 'IP_LOCATION' || g.source === 'MANUAL'
  if (!g.mismatch)
    return <p className="mb-2 text-xs text-label">Sesuai posisi kapal terakhir ({g.distance_km} km).</p>
  return (
    <p role="status" className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
      Lokasi laporan berjarak <b>{g.distance_km} km</b> dari posisi kapal terakhir (ambang {g.threshold_km} km).
      {weak && ' Sumber lokasi kurang andal (IP/manual); konfirmasi ke Site Medic.'}
    </p>
  )
}

// ---------------------------------------------------------------- 7 Timeline, 8 Audit

function Timeline({ detail: d }: Props) {
  const events = useCaseEvents(d.id)
  return (
    <section className={card}>
      <h3 className="mb-3 font-semibold">Timeline</h3>
      <ErrorNotice error={events.error} />
      <ol className="flex flex-col gap-3 border-l-2 border-soft-line pl-4">
        {(events.data ?? []).map((e) => (
          <li key={e.id} className="text-sm">
            <p className="text-xs text-label">
              {formatTime(e.event_at)} · {e.actor.full_name}
            </p>
            <p>{timelineText(e.event_type, e.data)}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Same sentences as the prototype timeline. */
function timelineText(type: string, data: Record<string, unknown>): string {
  switch (type) {
    case 'CREATE':
      return data.draft ? 'Emergency Case dibuat oleh Site Medic' : 'Emergency Case dibuka dari laporan masuk'
    case 'SUBMIT_ASSESSMENT':
      return data.resubmit ? 'Site Medic mengirim informasi tambahan' : 'Assessment dikirim ke Alarm Center'
    case 'CLAIM':
      return data.info_returned ? 'Alarm Center menerima update dari Site Medic' : 'Alarm Center membuka case (New → Assigned)'
    case 'RESOLVE':
      return 'Case diselesaikan oleh Alarm Center (Resolved)'
    case 'REQUEST_INFO':
      return 'Alarm Center meminta informasi tambahan (Pending Information)'
    case 'ESCALATE':
      return 'Case dieskalasi ke dokter'
    case 'PROCEED_EVACUATION':
      return 'Alarm Center melanjutkan ke Evacuation Coordination'
    case 'SUBMIT_CLINICAL':
      return 'Clinical Decision dikirim oleh dokter'
    case 'UPDATE_EVACUATION':
      return `Evakuasi: ${EVAC_STATUS_WEB[data.evacuation_status as keyof typeof EVAC_STATUS_WEB] ?? data.evacuation_status}`
    case 'CONFIRM_HANDOVER':
      return 'Serah terima RS dikonfirmasi'
    case 'CLOSE':
      return 'Case ditutup (Closed)'
    default:
      return type
  }
}

const AUDIT_LABEL: Record<string, string> = {
  CREATE_CASE: 'Create Case',
  CLAIM_CASE: 'Claim Case',
  ACKNOWLEDGE_INFO_RETURN: 'Acknowledge Info Return',
  ALARM_DECISION: 'Alarm Decision',
  RESUBMIT_ASSESSMENT: 'Resubmit Assessment',
  SUBMIT_CLINICAL_DECISION: 'Submit Clinical Decision',
  UPDATE_EVACUATION: 'Update Evacuation',
  UPDATE_STATUS: 'Update Status',
  CLOSE_CASE: 'Close Case',
  UPDATE_CASE: 'Update Case',
  ADD_WORK_LOG: 'Add Work Log',
}
const codeLabel = (v: string | null) => (v ? (STATUS_WEB[v as keyof typeof STATUS_WEB] ?? EVAC_STATUS_WEB[v as keyof typeof EVAC_STATUS_WEB] ?? v) : '')

function Audit({ detail: d }: Props) {
  const audit = useCaseAudit(d.id)
  return (
    <section className={card}>
      <h3 className="mb-3 font-semibold">Audit Trail</h3>
      <ErrorNotice error={audit.error} />
      <DataTable
        caption="Audit Trail"
        rows={audit.data ?? []}
        rowKey={(r) => r.id}
        columns={[
          { key: 't', header: 'Timestamp', cell: (r) => formatTime(r.occurred_at) },
          { key: 'u', header: 'User', cell: (r) => r.actor_name ?? '—' },
          { key: 'r', header: 'Role', cell: (r) => (r.role_code ? roleLabel(r.role_code) : '—') },
          { key: 'a', header: 'Action', cell: (r) => AUDIT_LABEL[r.action] ?? r.action },
          { key: 'f', header: 'Field', cell: (r) => r.field ?? '—' },
          { key: 'p', header: 'Previous', cell: (r) => codeLabel(r.previous) || '—' },
          { key: 'n', header: 'New', cell: (r) => codeLabel(r.next) || '—' },
          { key: 'i', header: 'IP', cell: (r) => r.ip ?? '—' },
          { key: 'd', header: 'Device', cell: () => '—' },
        ]}
      />
    </section>
  )
}

// ---------------------------------------------------------------- 9 Final Report, 10 Executive View

function FinalReport({ detail: d, state: c }: Props) {
  if (c.status !== 'Resolved' && c.status !== 'Closed')
    return <p className={`${card} text-sm text-label`}>Final Report hanya tersedia setelah case Resolved atau Closed.</p>
  const r = d.review ?? {}
  const e = d.evacuation ?? {}
  const cl = d.clinical ?? {}
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2 print:hidden">
        {/* shortcut: Generate/Download PDF use the browser print dialog ("Save as PDF"); add server PDF when a signed report is needed. */}
        {['Generate', 'Download PDF', 'Print'].map((t) => (
          <button key={t} type="button" onClick={() => window.print()} className={t === 'Generate' ? btnPrimary : btnGhost}>
            {t}
          </button>
        ))}
      </div>
      <Grid>
        <KvCard title="1. Executive Summary" rows={[['Ringkasan', `${d.case_no} · ${displayStatus(c)} · ${PRIORITY[c.priority].label} · ${c.severity}`]]} />
        <KvCard title="2. Case Information" rows={[['Case Number', d.case_no], ['Created', formatTime(d.created_at)], ['Closed', d.closed_at ? formatTime(d.closed_at) : '']]} />
        <KvCard title="3. Patient" rows={[['Nama', d.patient?.name], ['NIP', d.patient?.employee_id], ['Usia', s(d.patient?.age)]]} />
        <KvCard title="4. Medical Assessment" rows={[['Events', d.patient?.events], ['Past History', d.patient?.past_history]]} />
        <KvCard title="5. Vital Sign" rows={[['HR', d.vital?.hr], ['BP', d.vital?.bp], ['SPO2', d.vital?.spo2], ['RR', d.vital?.rr], ['TEMP', d.vital?.temp]]} />
        <KvCard title="6. GPS & Field Situation" rows={[['Site', d.geo?.site_name], ['Koordinat', d.geo?.lat != null ? `${d.geo.lat}, ${d.geo.lng}` : ''], ['Kondisi', d.field_situation?.condition]]} />
        <KvCard title="7. Alarm Center Review" rows={[['Decision', r.decision], ['Review Notes', r.review_notes], ['Closure Notes', r.closure_notes]]} />
        <KvCard title="8. Clinical Decision" rows={[['Diagnosis Utama', cl.diagnosis_primary], ['Risk Level', cl.risk_level]]} />
        <KvCard title="9. Medication Instruction" rows={[['Medication', cl.medication_instruction], ['Dose', cl.dose]]} />
        <KvCard title="10. Execution Instruction" rows={[['Execution', cl.execution_instruction], ['Monitoring', cl.monitoring_instruction]]} />
        <KvCard title="11. Evacuation Summary" rows={[['Status', c.evacuation.status], ['Type', c.evacuation.type], ['PIC', e.pic]]} />
        <KvCard title="12. Hospital Referral" rows={[['Hospital', e.hospital], ['Contact', e.hospital_contact]]} />
      </Grid>
    </div>
  )
}

function ExecutiveView({ now }: Props) {
  const cases = useCases('', '')
  const rows = cases.rows.filter((r) => r.submitted_at)
  const today = new Date(now).toDateString()
  const critical = rows.filter((r) => isCritical({ priority: r.priority_code, severity: SEVERITY_WEB[r.severity_code], clinical: { submitted: r.clinical_submitted_at != null } }))
  const kpi: [string, string | number][] = [
    ['Kasus hari ini', rows.filter((r) => new Date(r.created_at).toDateString() === today).length],
    ['Kasus kritis', critical.length],
    ['Evakuasi berjalan', rows.filter((r) => r.operational_status === 'IN_PROGRESS' && r.workflow === 'EVACUATION').length],
    ['Telemedicine aktif', 0],
    // shortcut: averages need event timestamps per case; computed by /v1/reports in step 8.
    ['Rata-rata Response', '—'],
    ['Rata-rata Review AC', '—'],
    ['Rata-rata Keputusan klinis', '—'],
    ['Rata-rata Evakuasi', '—'],
  ]
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {kpi.map(([k, v]) => (
          <div key={k} className={card}>
            <p className="label-caps">{k}</p>
            <p className="mt-1 text-2xl font-bold">{v}</p>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {['By Facility', 'By Classification', 'By Severity', 'By Priority', 'By Evacuation Type', 'Monthly Trend', 'Hospital Referral', 'SLA Compliance'].map((t) => (
          <div key={t} className={`${card} text-sm`}>
            <p className="font-semibold">{t}</p>
            <p className="mt-6 text-center text-label">Belum ada chart</p>
          </div>
        ))}
      </div>
    </div>
  )
}

const WL_TYPES = ['ALARM_CENTER_REVIEW', 'ESCALATION', 'EVACUATION_COORDINATION', 'HOSPITAL_HANDOVER', 'CLOSURE', 'ASSESSMENT_UPDATE', 'CLINICAL_DECISION'] as const

export function TabBody({ tab, ...p }: Props & { tab: Tab }) {
  switch (tab) {
    case 'Summary':
      return <Summary {...p} />
    case 'Assessment':
      return <AssessmentView detail={p.detail} />
    case 'Alarm Center Review':
      return <Review {...p} />
    case 'Clinical Decision':
      return <Clinical {...p} />
    case 'Evacuation & Referral':
      return <Evacuation {...p} />
    case 'Medical Work Log':
      return <WorkLogPanel caseId={p.detail.id} types={[...WL_TYPES]} disabled={p.state.status === 'Closed'} />
    case 'Riwayat':
      return <HistoryTab caseId={p.detail.id} openedAt={p.detail.created_at} />
    case 'Timeline':
      return <Timeline {...p} />
    case 'Audit Trail':
      return <Audit {...p} />
    case 'Final Report':
      return <FinalReport {...p} />
    case 'Executive View':
      return <ExecutiveView {...p} />
  }
}
