import { useDeferredValue, useEffect, useState } from 'react'
import { useForm, type UseFormRegister } from 'react-hook-form'
import { useSearchParams } from 'react-router-dom'
import { PriorityBadge, StatusBadge } from '../../components/Badges'
import { CaseHeader } from '../../components/CaseHeader'
import { ResizableAside } from '../../components/ResizableAside'
import { ErrorNotice } from '../../components/ErrorNotice'
import { FormGrid, type FieldDef } from '../../components/FormGrid'
import { LocationMap } from '../../components/LocationMap'
import { PRIORITY } from '../../components/tokens'
import { confirm } from '../../lib/confirm'
import { useIsPhone } from '../../lib/useIsPhone'
import { pushToast } from '../../lib/toast'
import { fromApi } from '../cases/adapter'
import { useCase, useCaseAction, useCases, type CaseCounts, type CaseGroup, useCreateDraft, useDeleteDraft, useRefCodes, useUpdateCase, type CaseDetail, type CaseOut, type CaseUpdateIn } from '../cases/api'
import { displayStatus, editableBySiteMedic } from '../cases/domain'
import { STATUS_WEB, WORKFLOW_WEB, SEVERITY_WEB } from '../cases/adapter'
import { formatTime } from '../cases/labels'
import { WorkLogPanel } from '../cases/WorkLogPanel'
import { Attachments } from '../cases/Attachments'
import { HistoryTab } from '../cases/HistoryTab'
import { MonitorSessionCard, MonitorVitals } from '../cases/VitalRecordingPanel'

/** Form values: everything a string (HTML inputs); converted to API types in `toBody`. */
type Form = {
  patient: { name: string; employee_id: string; company: string; age: string; last_meal: string; has_allergies: string; allergies: string; has_medications: string; medications: string; past_history: string; events: string }
  geo: { site_name: string; facility_type: string; source: string; lat: string; lng: string; accuracy_m: string; measured_at: string }
  field_situation: { incident_at: string; condition: string; chronology: string; env_risk: string; evac_access: string }
}

const s = (v: unknown) => (v == null ? '' : String(v))
const yn = (v: boolean | null | undefined) => (v == null ? '' : v ? 'yes' : 'no')
/** ISO -> value of <input type="datetime-local"> in the browser's zone. */
const local = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function toForm(d: CaseDetail): Form {
  const p = d.patient ?? {}
  const g = d.geo ?? {}
  const f = d.field_situation ?? {}
  return {
    patient: { name: s(p.name), employee_id: s(p.employee_id), company: s(p.company), age: s(p.age), last_meal: s(p.last_meal), has_allergies: yn(p.has_allergies), allergies: s(p.allergies), has_medications: yn(p.has_medications), medications: s(p.medications), past_history: s(p.past_history), events: s(p.events) },
    geo: { site_name: s(g.site_name), facility_type: s(g.facility_type), source: s(g.source), lat: s(g.lat), lng: s(g.lng), accuracy_m: s(g.accuracy_m), measured_at: local(g.measured_at) },
    field_situation: { incident_at: local(f.incident_at), condition: s(f.condition), chronology: s(f.chronology), env_risk: s(f.env_risk), evac_access: s(f.evac_access) },
  }
}

const orNull = (v: string) => v.trim() || null
const num = (v: string) => (v.trim() === '' ? null : Number(v))
const iso = (v: string) => (v ? new Date(v).toISOString() : null)
const bool = (v: string) => (v === '' ? null : v === 'yes')

export function toBody(f: Form): CaseUpdateIn {
  const p = f.patient
  const g = f.geo
  const x = f.field_situation
  return {
    patient: {
      name: orNull(p.name), employee_id: orNull(p.employee_id), company: orNull(p.company), age: num(p.age), last_meal: orNull(p.last_meal),
      has_allergies: bool(p.has_allergies), allergies: p.has_allergies === 'yes' ? orNull(p.allergies) : null,
      has_medications: bool(p.has_medications), medications: p.has_medications === 'yes' ? orNull(p.medications) : null,
      past_history: orNull(p.past_history), events: orNull(p.events),
    },
    geo: { site_name: orNull(g.site_name), facility_type: orNull(g.facility_type), source: orNull(g.source), lat: num(g.lat), lng: num(g.lng), accuracy_m: num(g.accuracy_m), measured_at: iso(g.measured_at) },
    field_situation: { incident_at: iso(x.incident_at), condition: orNull(x.condition), chronology: orNull(x.chronology), env_risk: orNull(x.env_risk), evac_access: orNull(x.evac_access) },
  }
}

const YES_NO = [
  { value: 'yes', label: 'Ya' },
  { value: 'no', label: 'Tidak' },
]
const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg px-4 text-sm font-semibold disabled:opacity-50'
const btnPrimary = `${btn} bg-primary text-white hover:bg-primary-hover`
const btnGhost = `${btn} border border-input-line bg-white text-text hover:border-primary`

/** Below this the fix is flagged, not rejected. TODO(SOP): confirm threshold with ops (spec K3). */
const LOW_ACCURACY_M = 100
const GEO_TIMEOUT_MS = 15_000
const GEO_ERRORS: Record<number, string> = {
  1: 'Izin lokasi ditolak. Aktifkan izin lokasi di browser atau isi manual.',
  2: 'Lokasi tidak tersedia. Isi manual.',
  3: 'Lokasi tidak didapat dalam 15 detik. Coba lagi atau isi manual.',
}
const GPS_SOURCES = ['BROWSER_GPS', 'MOBILE_GPS']
const INSECURE_MSG = 'Ambil lokasi otomatis hanya tersedia lewat HTTPS. Isi koordinat manual atau klik titik di peta.'

type Chip = 'All' | 'Editable' | 'Pending' | 'Locked'
const editable = (c: CaseOut) => editableBySiteMedic({ status: STATUS_WEB[c.operational_status], workflow: WORKFLOW_WEB[c.workflow] })
/** Chip -> server group + count key. Lists and numbers come from the same server filter (no client-side split). */
const CHIPS: Record<Chip, { group?: CaseGroup; count: keyof CaseCounts }> = {
  All: { count: 'all' },
  Editable: { group: 'EDITABLE', count: 'editable' },
  Pending: { group: 'PENDING', count: 'pending' },
  Locked: { group: 'LOCKED', count: 'locked' },
}
const webStatus = (c: CaseOut) => displayStatus({ status: STATUS_WEB[c.operational_status], infoReturnedAt: c.info_returned_at })

/** Left column "My cases" (§6.2): count, filter chips, cards with a priority-coloured edge. */
function MyCases({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const [chip, setChip] = useState<Chip>('All')
  const [search, setSearch] = useState('')
  // Server search (all pages); deferred so typing does not fire a request per key while React is busy.
  const q = useDeferredValue(search.trim())
  const cases = useCases('', q, CHIPS[chip].group)
  const counts = cases.counts
  const rows = cases.rows
  return (
    <ResizableAside id="my-cases" label="My cases" defaultWidth={300} className={card}>
      <h2 id="my-cases" className="flex items-center gap-2 font-semibold">
        My cases <span className="rounded-full bg-chip px-2 text-xs">{counts?.all ?? '…'}</span>
      </h2>
      <input
        type="search"
        aria-label="Cari case"
        placeholder="Cari nomor case, nama, site…"
        maxLength={40}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-9 rounded-lg border border-input-line bg-white px-3 text-sm"
      />
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(CHIPS) as Chip[]).map((k) => (
          <button key={k} type="button" aria-pressed={chip === k} onClick={() => setChip(k)} className={`h-8 rounded-full border px-3 text-xs font-semibold ${chip === k ? 'border-primary bg-primary text-white' : 'border-input-line bg-white'}`}>
            {k} <span className="font-normal opacity-80">{counts?.[CHIPS[k].count] ?? ''}</span>
          </button>
        ))}
      </div>
      <ErrorNotice error={cases.error} />
      <ul className="flex flex-col gap-2">
        {rows.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              aria-current={c.id === selected ? 'true' : undefined}
              onClick={() => onSelect(c.id)}
              className={`w-full rounded-lg border border-l-4 border-card-line px-3 py-2 text-left ${PRIORITY[c.priority_code].edge} ${c.id === selected ? 'bg-[#EAF6F2]' : 'bg-white hover:bg-page'}`}
            >
              <span className="flex items-start justify-between gap-2">
                <span title={c.patient_name || undefined} className="line-clamp-2 min-w-0 text-[13px] leading-tight font-semibold break-words">{c.patient_name || 'Untitled patient'}</span>
                <span className="shrink-0"><PriorityBadge priority={c.priority_code} /></span>
              </span>
              <span className="block font-mono text-[11px] text-label">{c.case_no}</span>
              <span className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                <StatusBadge status={webStatus(c)} short />
                <span className="text-label">{editable(c) ? 'Editable' : 'Locked'}</span>
              </span>
            </button>
          </li>
        ))}
        {!cases.isPending && rows.length === 0 && <li className="text-sm text-label">{q ? `Tidak ada case untuk "${q}".` : 'Belum ada case.'}</li>}
      </ul>
      {cases.hasNextPage && (
        <button type="button" onClick={() => cases.fetchNextPage()} disabled={cases.isFetchingNextPage} className={btnGhost}>
          {cases.isFetchingNextPage ? 'Memuat…' : `Muat lebih banyak (${rows.length} dari ${counts?.[CHIPS[chip].count] ?? '?'})`}
        </button>
      )}
    </ResizableAside>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={card}>
      <h3 className="mb-3 font-semibold">{title}</h3>
      {children}
    </section>
  )
}

/** Site Medic workspace for one case (§6.2): header, meta, SAMPLE, vitals, GPS, field, work log, action bar. */
/** Also rendered inside the Alarm Center for a draft its own user created (ACS-02), same form and rules. */
export function CaseWorkspace({ detail, onDeleted }: { detail: CaseDetail; onDeleted: () => void }) {
  const companies = useRefCodes('COMPANY')
  const facilities = useRefCodes('SITE_FACILITY_TYPE')
  const sources = useRefCodes('LOCATION_SOURCE')
  const classes = useRefCodes('CASE_CLASSIFICATION')
  const update = useUpdateCase()
  const act = useCaseAction()
  const del = useDeleteDraft()
  const { register, handleSubmit, reset, watch, setValue, getValues } = useForm<Form>({ defaultValues: toForm(detail) })
  // Follow the server copy (poll, other users) without wiping unsent edits; after a save the form
  // is reset to what was sent, so it is clean and follows the server again.
  useEffect(() => reset(toForm(detail), { keepDirtyValues: true }), [detail, reset])

  const phone = useIsPhone()
  // Browsers only expose geolocation on HTTPS or localhost; on plain HTTP the map + manual input still work.
  const insecure = window.isSecureContext === false
  const [locating, setLocating] = useState(false)
  const c = fromApi(detail)
  const ro = !editableBySiteMedic(c)
  const opts = (q: typeof companies) => (q.data ?? []).map((r) => ({ value: r.code, label: r.label }))
  const label = (q: typeof companies, code: string) => q.data?.find((r) => r.code === code)?.label ?? code

  const sample: FieldDef<Form>[] = [
    { name: 'patient.name', label: 'Nama Karyawan' },
    { name: 'patient.employee_id', label: 'Nomor Induk Pekerja' },
    { name: 'patient.company', label: 'Company', kind: 'select', options: opts(companies), placeholder: 'Pilih company…', wide: true },
    { name: 'patient.age', label: 'Usia', kind: 'number' },
    { name: 'patient.last_meal', label: 'Last Meal' },
    { name: 'patient.has_allergies', label: 'Allergies', kind: 'select', options: YES_NO },
    { name: 'patient.allergies', label: 'Detail alergi' },
    { name: 'patient.has_medications', label: 'Medications', kind: 'select', options: YES_NO },
    { name: 'patient.medications', label: 'Detail obat' },
    { name: 'patient.past_history', label: 'Past Medical History', kind: 'textarea', wide: true },
    { name: 'patient.events', label: 'Events / Kronologi / Mekanisme Trauma', kind: 'textarea', wide: true },
  ]
  const geo: FieldDef<Form>[] = [
    { name: 'geo.site_name', label: 'Nama Lokasi / Site Name' },
    { name: 'geo.facility_type', label: 'Jenis Fasilitas', kind: 'select', options: opts(facilities) },
    { name: 'geo.source', label: 'Location Source', kind: 'select', options: opts(sources) },
    { name: 'geo.lat', label: 'GPS Latitude', kind: 'number' },
    { name: 'geo.lng', label: 'GPS Longitude', kind: 'number' },
    { name: 'geo.accuracy_m', label: 'Location Accuracy (m)', kind: 'number' },
    { name: 'geo.measured_at', label: 'Location Timestamp', kind: 'datetime-local' },
  ]
  const field: FieldDef<Form>[] = [
    { name: 'field_situation.incident_at', label: 'Waktu Kejadian', kind: 'datetime-local' },
    { name: 'field_situation.condition', label: 'Kondisi Lapangan' },
    { name: 'field_situation.chronology', label: 'Tambahan Kronologi', kind: 'textarea', wide: true },
    { name: 'field_situation.env_risk', label: 'Risiko Lingkungan' },
    { name: 'field_situation.evac_access', label: 'Akses Evakuasi' },
  ]

  const save = (after?: () => void) =>
    handleSubmit((f) => update.mutate({ caseId: detail.id, body: toBody(f) }, { onSuccess: () => (reset(f), (after ?? (() => pushToast('Draft tersimpan.')))()) }))()

  function submit() {
    const f = getValues()
    if (!f.patient.name.trim() || !f.geo.site_name.trim()) {
      pushToast('Lengkapi Nama Karyawan dan Nama Lokasi sebelum submit.')
      return
    }
    save(() => act.mutate({ caseId: detail.id, body: { action: 'SUBMIT_ASSESSMENT' } }, { onSuccess: () => pushToast('Update dikirim ke Alarm Center.') }))
  }

  const dirty = { shouldDirty: true }
  function locate() {
    if (insecure) return pushToast(INSECURE_MSG)
    if (!navigator.geolocation) return pushToast('Browser tidak mendukung lokasi.')
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false)
        setValue('geo.lat', pos.coords.latitude.toFixed(6), dirty)
        setValue('geo.lng', pos.coords.longitude.toFixed(6), dirty)
        setValue('geo.accuracy_m', String(Math.round(pos.coords.accuracy)), dirty)
        setValue('geo.source', phone ? 'MOBILE_GPS' : 'BROWSER_GPS', dirty)
        setValue('geo.measured_at', local(new Date(pos.timestamp).toISOString()), dirty)
      },
      (e) => {
        setLocating(false)
        pushToast(GEO_ERRORS[e.code] ?? 'Lokasi tidak bisa diambil. Isi manual.')
      },
      { enableHighAccuracy: true, timeout: GEO_TIMEOUT_MS, maximumAge: 0 },
    )
  }
  /** A point typed, clicked or dragged by hand: no GPS accuracy, time = now (GEO-06, GEO-11). */
  function setManual(lat?: number, lng?: number) {
    if (lat != null && lng != null) {
      setValue('geo.lat', lat.toFixed(6), dirty)
      setValue('geo.lng', lng.toFixed(6), dirty)
    }
    setValue('geo.source', 'MANUAL', dirty)
    setValue('geo.accuracy_m', '', dirty)
    setValue('geo.measured_at', local(new Date().toISOString()), dirty)
  }
  // GEO-07: typing a coordinate makes it a manual one.
  useEffect(() => {
    const sub = watch((_, { name, type }) => {
      if (type !== 'change' || (name !== 'geo.lat' && name !== 'geo.lng') || getValues('geo.source') === 'MANUAL') return
      setValue('geo.source', 'MANUAL', { shouldDirty: true })
      setValue('geo.accuracy_m', '', { shouldDirty: true })
      setValue('geo.measured_at', local(new Date().toISOString()), { shouldDirty: true })
    })
    return () => sub.unsubscribe()
  }, [watch, getValues, setValue])

  const status = displayStatus(c)
  const name = watch('patient.name')
  const site = watch('geo.site_name')
  const [gLat, gLng, gAcc, gSource] = watch(['geo.lat', 'geo.lng', 'geo.accuracy_m', 'geo.source'])
  const numOrNull = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v))
  const acc = numOrNull(gAcc)

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 pb-24">
      <CaseHeader
        caseNumber={detail.case_no}
        title={name || site ? `${name || 'Untitled patient'} · ${site || 'No site yet'}` : 'Untitled patient · No site yet'}
        status={status}
        priority={c.priority}
        severity={SEVERITY_WEB[detail.severity_code]}
        workflow={c.workflow}
      />
      {ro && (
        <p role="status" className="rounded-lg border border-todo-line bg-todo-bg px-4 py-3 text-sm text-todo-text">
          Case ini tidak dapat diedit (status: {status}).
        </p>
      )}
      {detail.operational_status === 'PENDING_INFORMATION' && (
        <p role="status" className="rounded-lg border border-todo-line bg-amber-bg px-4 py-3 text-sm text-amber-text">
          <b>Alarm Center meminta informasi tambahan.</b> {detail.review?.notes_for_site_medic ?? ''}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ['Source', detail.source === 'SITE_MEDIC' ? 'Site Medic' : 'Alarm Center'],
          ['Created by', detail.creator.full_name],
          ['Classification', label(classes, detail.classification_code)],
          ['Created at', formatTime(detail.created_at)],
        ].map(([k, v]) => (
          <div key={k} className={card}>
            <p className="label-caps">{k}</p>
            <p className="mt-1 text-sm font-semibold">{v}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Section title="Patient / SAMPLE history">
          <FormGrid fields={sample} register={register as UseFormRegister<Form>} disabled={ro} idPrefix="sm" />
        </Section>
        {/* Vitals come from the bedside monitor (web reference); no manual snapshot here. The monitor
            is confirmed after the case is sent (the API refuses drafts). */}
        {detail.submitted_at ? (
          <>
            <MonitorSessionCard caseId={detail.id} disabled={detail.operational_status === 'CLOSED'} />
            <MonitorVitals caseId={detail.id} siteMedic disabled={detail.operational_status === 'CLOSED'} />
          </>
        ) : (
          <p className="rounded-[14px] border border-card-line bg-white p-4 text-sm text-label">Konfirmasi monitor pasien tersedia setelah kasus dikirim ke Alarm Center.</p>
        )}
      </div>

      <Section title="GPS Location">
        <FormGrid fields={geo} register={register} disabled={ro} columns={3} idPrefix="sm" />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={locate} disabled={ro || locating} className={btnGhost}>
            {locating ? 'Mengambil lokasi…' : 'Ambil Lokasi Saat Ini'}
          </button>
          <button
            type="button"
            onClick={() => {
              setManual()
              document.getElementById('sm-geo-lat')?.focus()
            }}
            disabled={ro}
            className={btnGhost}
          >
            Input Manual
          </button>
          <button type="button" onClick={locate} disabled={ro || locating || !GPS_SOURCES.includes(gSource)} className={btnGhost}>
            Refresh
          </button>
        </div>
        {acc != null && acc > LOW_ACCURACY_M && (
          <p role="status" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Akurasi rendah (±{acc} m). Periksa titik di peta atau isi manual.
          </p>
        )}
        <div className="mt-3">
          <LocationMap lat={numOrNull(gLat)} lng={numOrNull(gLng)} accuracyM={acc} onPick={ro ? undefined : setManual} />
        </div>
        <p className="mt-2 text-xs text-label">
          {insecure ? INSECURE_MSG : 'Lokasi dari browser/IP bisa kurang akurat; sumber lokasi ikut dicatat.'}
        </p>
      </Section>

      <Section title="Field Situation">
        <FormGrid fields={field} register={register} disabled={ro} idPrefix="sm" />
      </Section>

      <Section title="Attachments">
        <Attachments caseId={detail.id} editable={!ro} />
      </Section>

      {/* Riwayat ringkas (VITAL_RECORDING.md, Site Medic): own vessel's case, after it was sent. */}
      {detail.submitted_at && (
        <details className="rounded-[14px] border border-card-line bg-white p-4">
          <summary className="cursor-pointer font-semibold">Riwayat</summary>
          <div className="mt-3">
            <HistoryTab caseId={detail.id} openedAt={detail.created_at} />
          </div>
        </details>
      )}

      <WorkLogPanel caseId={detail.id} types={['ASSESSMENT_UPDATE']} />

      <ErrorNotice error={update.error ?? act.error ?? del.error} />

      <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 rounded-[14px] border border-card-line bg-white p-3 shadow-lg">
        <button type="button" disabled title="Segera hadir" className={btnGhost}>
          Telemedicine (soon)
        </button>
        <button type="button" onClick={() => save()} disabled={ro || update.isPending} className={btnGhost}>
          Save Draft
        </button>
        {!detail.submitted_at && (
          <button
            type="button"
            onClick={async () =>
              (await confirm({ title: 'Hapus draft ini?', message: 'Draft yang belum dikirim akan dihapus beserta isinya.', confirmLabel: 'Hapus draft', danger: true })) &&
              del.mutate(detail.id, { onSuccess: () => (pushToast('Case dihapus.'), onDeleted()) })
            }
            disabled={del.isPending}
            className={`${btn} border border-red-text/40 bg-white text-red-text`}
          >
            Delete
          </button>
        )}
        <button type="button" onClick={submit} disabled={ro || update.isPending || act.isPending} className={btnPrimary}>
          Submit to Alarm Center
        </button>
      </div>
    </div>
  )
}

/** `/site-medic?case=` (HANDOFF §6.2). */
export function SiteMedicPage() {
  const [params, setParams] = useSearchParams()
  const selected = params.get('case')
  const select = (id: string | null) => setParams(id ? { case: id } : {})
  const detail = useCase(selected)
  const create = useCreateDraft()
  const d = detail.data
  const ro = d ? !editableBySiteMedic(fromApi(d)) : false

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <MyCases selected={selected} onSelect={select} />
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs text-label">
              Field intake · {ro ? 'Read-only' : 'Editable'} · {d ? (d.submitted_at ? 'Existing case' : 'New draft') : 'Belum ada case dipilih'}
            </p>
            <h1 className="font-display text-2xl font-bold">Site Medic Workspace</h1>
          </div>
          <button
            type="button"
            onClick={() => create.mutate(undefined, { onSuccess: (c) => (pushToast(`Draft ${c.case_no} dibuat.`), select(c.id)) })}
            disabled={create.isPending}
            className={btnPrimary}
          >
            + New Emergency Case
          </button>
        </div>
        <ErrorNotice error={create.error ?? detail.error} />
        {d ? (
          <CaseWorkspace key={d.id} detail={d} onDeleted={() => select(null)} />
        ) : (
          !selected && <p className={`${card} text-sm text-label`}>Pilih case dari My cases, atau buat New Emergency Case.</p>
        )}
      </div>
    </div>
  )
}
