import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useSearchParams } from 'react-router-dom'
import { PriorityBadge, StatusBadge } from '../../components/Badges'
import { CaseHeader } from '../../components/CaseHeader'
import { ResizableAside } from '../../components/ResizableAside'
import { DeviceTodo } from '../../components/DeviceTodo'
import { ErrorNotice } from '../../components/ErrorNotice'
import { FormGrid, type FieldDef } from '../../components/FormGrid'
import { LocationMap } from '../../components/LocationMap'
import { KvCard } from '../../components/KvCard'
import { PRIORITY, type Priority } from '../../components/tokens'
import { pushToast } from '../../lib/toast'
import { AssessmentView } from '../alarm-center/tabs'
import { fromApi, SEVERITY_WEB, STATUS_WEB } from '../cases/adapter'
import { useCase, useCaseAction, useRefCodes, useUpdateCase, type CaseDetail, type CaseUpdateIn } from '../cases/api'
import { displayStatus } from '../cases/domain'
import { HistoryTab } from '../cases/HistoryTab'
import { VitalChart } from '../cases/VitalChart'
import { LivePatientMonitor } from '../cases/LivePatientMonitor'
import { VitalRecordingPanel } from '../cases/VitalRecordingPanel'
import { WorkLogPanel } from '../cases/WorkLogPanel'
import { useMyCases, type MyCase } from './api'

const TABS = ['Patient Summary', 'Assessment', 'Vital Sign & EKG', 'Riwayat', 'Telemedicine', 'Clinical Decision', 'Medical Work Log'] as const
type Tab = (typeof TABS)[number]
// ponytail: Telemedicine (video session) hidden until it exists; remove from this list to show again.
const VISIBLE_TABS = TABS.filter((t) => t !== 'Telemedicine')

const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg border px-4 text-sm font-semibold disabled:opacity-50'
const btnPrimary = `${btn} border-primary bg-primary text-white hover:bg-primary-hover`
const btnGhost = `${btn} border-input-line bg-white text-text hover:border-primary`
const s = (v: unknown) => (v == null ? '' : String(v))
const DECISION: Record<string, string> = {
  RESOLVE_BY_ALARM_CENTER: 'Resolve by Alarm Center',
  REQUEST_MORE_INFORMATION: 'Request More Information',
  ESCALATE_TO_DOCTOR: 'Escalate to Specialist Doctor',
  PROCEED_TO_EVACUATION: 'Proceed to Evacuation Coordination',
}

/** Escalated queue (§6.4): this doctor's assignments whose case is Escalated or In Progress. */
function EscalatedQueue({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const mine = useMyCases()
  const [q, setQ] = useState('')
  const base = (mine.data ?? []).filter(
    (m) => ['ASSIGNED', 'ACCEPTED', 'IN_CONSULTATION'].includes(m.assignment.status) && ['ESCALATED', 'IN_PROGRESS'].includes(m.case_status),
  )
  const needle = q.trim().toLowerCase()
  const rows = base.filter((m) => !needle || `${m.patient_name ?? ''} ${m.case_no} ${m.site_name ?? ''}`.toLowerCase().includes(needle))
  return (
    <ResizableAside id="escalated-queue" label="Escalated queue" defaultWidth={340} className={card}>
      <h2 id="dq-title" className="flex items-center gap-2 font-semibold">
        Escalated queue <span className="rounded-full bg-chip px-2 text-xs">{base.length}</span>
      </h2>
      <input aria-label="Cari case" placeholder="Cari nama, case, site…" value={q} onChange={(e) => setQ(e.target.value)} className="h-10 rounded-lg border border-input-line px-3 text-sm" />
      <ErrorNotice error={mine.error} />
      <ul className="flex flex-col gap-2">
        {rows.map((m: MyCase) => {
          const id = m.assignment.case_id
          const p = m.priority_code as Priority
          return (
            <li key={m.assignment.id}>
              <button
                type="button"
                aria-current={id === selected ? 'true' : undefined}
                onClick={() => onSelect(id)}
                className={`w-full rounded-lg border border-l-4 px-3 py-2 text-left ${PRIORITY[p].edge} ${id === selected ? 'border-[#5FB5A3] bg-[#EAF6F2]' : 'border-soft-line bg-white hover:bg-page'}`}
              >
                <span className="flex items-start justify-between gap-2">
                  <span title={m.patient_name || undefined} className="line-clamp-2 min-w-0 text-[13px] leading-tight font-semibold break-words">{m.patient_name || 'Untitled patient'}</span>
                  <span className="flex shrink-0 gap-1">
                    <PriorityBadge priority={p} />
                    <StatusBadge status={STATUS_WEB[m.case_status as keyof typeof STATUS_WEB]} short />
                  </span>
                </span>
                <span className="mt-1 block truncate text-[11px] text-label">
                  <span className="font-mono">{m.case_no}</span> · {m.site_name || '—'}
                </span>
              </button>
            </li>
          )
        })}
        {!mine.isPending && rows.length === 0 && <li className="text-sm text-label">Tidak ada case.</li>}
      </ul>
    </ResizableAside>
  )
}

function PatientSummary({ detail: d }: { detail: CaseDetail }) {
  const companies = useRefCodes('COMPANY')
  const facilities = useRefCodes('SITE_FACILITY_TYPE')
  const label = (q: typeof companies, code?: string | null) => (code ? (q.data?.find((r) => r.code === code)?.label ?? code) : '')
  const p = d.patient ?? {}
  const r = d.review ?? {}
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <KvCard
        title="Patient Summary"
        rows={[
          ['Nama', p.name],
          ['NIP', p.employee_id],
          ['Company', label(companies, p.company)],
          ['Usia', s(p.age)],
          ['Kronologi', p.events],
          ['Alergi', p.has_allergies ? p.allergies : 'Tidak'],
          ['Obat', p.has_medications ? p.medications : 'Tidak'],
          ['Riwayat', p.past_history],
          ['Lokasi', `${s(d.geo?.site_name) || '—'} · ${label(facilities, d.geo?.facility_type) || '—'}`],
        ]}
      />
      <KvCard
        title="Escalation context"
        rows={[
          ['Notes dari Alarm Center', r.notes_for_doctor],
          ['Escalation Reason', r.escalation_reason],
          ['Assigned Doctor', d.doctor?.full_name],
          ['Alarm Decision', r.decision ? DECISION[r.decision] : ''],
          ['Priority', PRIORITY[d.priority_code].label],
          ['Severity', SEVERITY_WEB[d.severity_code]],
        ]}
      />
      {d.geo?.lat != null && (
        <section className="rounded-[14px] border border-card-line bg-white p-4 xl:col-span-2" aria-labelledby="doctor-map-title">
          <h3 id="doctor-map-title" className="mb-3 font-semibold">
            Peta Lokasi
          </h3>
          <LocationMap lat={d.geo.lat} lng={d.geo.lng ?? null} accuracyM={d.geo.accuracy_m} />
        </section>
      )}
    </div>
  )
}

function VitalSnapshot({ detail: d }: { detail: CaseDetail }) {
  const v = d.vital ?? {}
  return (
    <div className="flex flex-col gap-4">
      <VitalRecordingPanel caseId={d.id} doctorStatus={d.doctor?.status} closed={d.operational_status === 'CLOSED'} />
      <LivePatientMonitor caseId={d.id} />
      <VitalChart caseId={d.id} openedAt={d.created_at} />
      <KvCard
        title="Snapshot vital sign"
        rows={[
          ['HR', v.hr],
          ['BP', v.bp],
          ['SPO2', v.spo2],
          ['RR', v.rr],
          ['TEMP', v.temp],
          ['EKG', (v.ekg ?? []).map((e, i) => `Ch${i + 1}: ${e || '—'}`).join(' · ')],
        ]}
      />
    </div>
  )
}

// ---------------------------------------------------------------- Clinical Decision (A12, A13)

type ClinicalForm = Record<
  | 'clinical_notes'
  | 'remote_exam'
  | 'diagnosis_primary'
  | 'diagnosis_differential'
  | 'risk_level'
  | 'emergency_classification'
  | 'medication_instruction'
  | 'dose'
  | 'administration_method'
  | 'drug_safety_notes'
  | 'execution_instruction'
  | 'monitoring_instruction'
  | 'stabilization_instruction'
  | 'evacuation_recommendation'
  | 'hospital_referral_recommendation'
  | 'priority_notes',
  string
>
const KEYS: (keyof ClinicalForm)[] = [
  'clinical_notes', 'remote_exam', 'diagnosis_primary', 'diagnosis_differential', 'risk_level', 'emergency_classification',
  'medication_instruction', 'dose', 'administration_method', 'drug_safety_notes', 'execution_instruction',
  'monitoring_instruction', 'stabilization_instruction', 'evacuation_recommendation', 'hospital_referral_recommendation', 'priority_notes',
] // prettier-ignore
const toForm = (d: CaseDetail): ClinicalForm => Object.fromEntries(KEYS.map((k) => [k, s(d.clinical?.[k])])) as ClinicalForm
export const toClinical = (f: ClinicalForm): NonNullable<CaseUpdateIn['clinical']> =>
  Object.fromEntries(KEYS.map((k) => [k, f[k].trim() || null])) as NonNullable<CaseUpdateIn['clinical']>

const FIELDS: FieldDef<ClinicalForm>[] = [
  { name: 'clinical_notes', label: 'Clinical Notes', kind: 'textarea', wide: true },
  { name: 'remote_exam', label: 'Remote Examination Summary', kind: 'textarea', wide: true },
  { name: 'diagnosis_primary', label: 'Diagnosis Utama' },
  { name: 'diagnosis_differential', label: 'Diagnosis Banding' },
  { name: 'risk_level', label: 'Risk Level', kind: 'select', options: [{ value: 'LOW', label: 'Low' }, { value: 'MODERATE', label: 'Moderate' }, { value: 'HIGH', label: 'High' }] },
  {
    name: 'emergency_classification',
    label: 'Emergency Classification',
    kind: 'select',
    options: [{ value: 'IMMEDIATE', label: 'Immediate' }, { value: 'URGENT', label: 'Urgent' }, { value: 'DELAYED', label: 'Delayed' }],
  },
  { name: 'medication_instruction', label: 'Medication Instruction', kind: 'textarea' },
  { name: 'dose', label: 'Dose' },
  { name: 'administration_method', label: 'Administration Method' },
  { name: 'drug_safety_notes', label: 'Drug Safety Notes' },
  { name: 'execution_instruction', label: 'Execution Instruction', kind: 'textarea' },
  { name: 'monitoring_instruction', label: 'Monitoring Instruction', kind: 'textarea' },
  { name: 'stabilization_instruction', label: 'Stabilization Instruction', kind: 'textarea' },
  { name: 'evacuation_recommendation', label: 'Evacuation Recommendation', kind: 'textarea' },
  { name: 'hospital_referral_recommendation', label: 'Hospital Referral Recommendation', kind: 'textarea' },
  { name: 'priority_notes', label: 'Priority Notes', kind: 'textarea' },
]

function ClinicalDecision({ detail: d }: { detail: CaseDetail }) {
  const update = useUpdateCase()
  const act = useCaseAction()
  const { register, handleSubmit, reset, getValues, setValue } = useForm<ClinicalForm>({ defaultValues: toForm(d) })
  // Follow the server copy (poll, other users) without wiping unsent edits; after a save the form
  // is reset to what was sent, so it is clean and follows the server again.
  useEffect(() => reset(toForm(d), { keepDirtyValues: true }), [d, reset])
  const off = d.clinical_submitted_at != null
  const busy = update.isPending || act.isPending
  const save = (after?: () => void) =>
    handleSubmit((f) => update.mutate({ caseId: d.id, body: { clinical: toClinical(f) } }, { onSuccess: () => (reset(f), (after ?? (() => pushToast('Draft tersimpan.')))()) }))()
  // A12: fill the recommendation only when empty (prototype), then save as draft.
  const recommend = (k: 'evacuation_recommendation' | 'hospital_referral_recommendation', text: string, msg: string) => {
    if (!getValues(k).trim()) setValue(k, text)
    save(() => pushToast(msg))
  }
  const submit = () =>
    save(() =>
      act.mutate(
        { caseId: d.id, body: { action: 'SUBMIT_CLINICAL' } },
        { onSuccess: () => pushToast('Clinical Decision dikirim. Melanjutkan ke Alarm Center…') },
      ),
    )
  const canSubmit = d.operational_status === 'ESCALATED'
  return (
    <section className={card} aria-labelledby="cd-title">
      <h3 id="cd-title" className="mb-3 font-semibold">
        Clinical Decision
      </h3>
      <FormGrid fields={FIELDS} register={register} disabled={off} idPrefix="cd" />
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" disabled={off || busy} onClick={() => save()} className={btnGhost}>
          Save Draft
        </button>
        <button type="button" disabled={off || busy} onClick={() => recommend('evacuation_recommendation', 'Direkomendasikan evakuasi segera.', 'Rekomendasi evakuasi ditambahkan.')} className={btnGhost}>
          Recommend Evacuation
        </button>
        <button type="button" disabled={off || busy} onClick={() => recommend('hospital_referral_recommendation', 'Rujuk ke RS Pusat Pertamina.', 'Rekomendasi rujukan ditambahkan.')} className={btnGhost}>
          Recommend Hospital Referral
        </button>
        <button type="button" disabled={off || busy || !canSubmit} onClick={submit} className={btnPrimary}>
          Submit to Alarm Center
        </button>
      </div>
      {off && <p className="mt-3 text-xs text-label">Clinical Decision sudah dikirim ke Alarm Center.</p>}
      <ErrorNotice error={update.error ?? act.error} />
    </section>
  )
}

function TabBody({ tab, detail }: { tab: Tab; detail: CaseDetail }) {
  switch (tab) {
    case 'Patient Summary':
      return <PatientSummary detail={detail} />
    case 'Assessment':
      return <AssessmentView detail={detail} vitals={false} />
    case 'Vital Sign & EKG':
      return <VitalSnapshot detail={detail} />
    case 'Telemedicine':
      return (
        <div className="flex flex-col gap-4">
          <DeviceTodo title="Telemedicine — live bedside strip + sesi video" />
          <p className={`${card} text-sm text-label`}>Sesi video belum dimulai. Telemedicine belum tersedia di versi ini.</p>
        </div>
      )
    case 'Clinical Decision':
      return <ClinicalDecision detail={detail} />
    case 'Riwayat':
      return <HistoryTab caseId={detail.id} openedAt={detail.created_at} />
    case 'Medical Work Log':
      return <WorkLogPanel caseId={detail.id} types={['CLINICAL_DECISION', 'ESCALATION']} disabled={detail.operational_status === 'CLOSED'} />
  }
}

/** `/doctor?case=` (HANDOFF §6.4). Accept/decline of the old assignment flow is not in the web UI (API only). */
export function DoctorPage() {
  const [params, setParams] = useSearchParams()
  const selected = params.get('case')
  const [tab, setTab] = useState<Tab>('Patient Summary')
  const detail = useCase(selected)
  const d = detail.data
  const c = useMemo(() => (d ? fromApi(d, d.doctor?.full_name) : null), [d])
  const select = (id: string) => {
    setParams({ case: id })
    setTab('Patient Summary')
  }
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <EscalatedQueue selected={selected} onSelect={select} />
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <ErrorNotice error={detail.error} />
        {!d || !c ? (
          <div className={`${card} text-sm text-label`}>
            <p>Pilih case dari antrian, atau tunggu eskalasi dari Alarm Center.</p>
          </div>
        ) : (
          <>
            <CaseHeader
              eyebrow="CLINICAL DECISION"
              caseNumber={d.case_no}
              title={d.patient?.name || 'Untitled patient'}
              subtitle={`${d.geo?.site_name || 'No site yet'} · Workflow ${c.workflow}`}
              status={displayStatus(c)}
              priority={c.priority}
              severity={c.severity}
              workflow={c.workflow}
              action={
                c.status === 'Escalated' && tab !== 'Clinical Decision' ? (
                  <button type="button" onClick={() => setTab('Clinical Decision')} className="h-10 rounded-lg bg-white px-4 text-sm font-semibold text-primary">
                    Isi Clinical Decision
                  </button>
                ) : undefined
              }
            />
            <div role="tablist" aria-label="Workspace dokter" className="flex gap-1 overflow-x-auto border-b border-soft-line">
              {VISIBLE_TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`h-10 shrink-0 border-b-2 px-3 text-sm whitespace-nowrap ${tab === t ? 'border-primary font-semibold text-primary' : 'border-transparent text-body'}`}
                >
                  {t}
                </button>
              ))}
            </div>
            <div role="tabpanel" aria-label={tab}>
              <TabBody tab={tab} detail={d} />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
