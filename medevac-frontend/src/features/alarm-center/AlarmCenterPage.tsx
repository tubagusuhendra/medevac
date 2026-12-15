import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { PriorityBadge, StatusBadge } from '../../components/Badges'
import { CaseHeader } from '../../components/CaseHeader'
import { ResizableAside } from '../../components/ResizableAside'
import { DeviceTodo } from '../../components/DeviceTodo'
import { ErrorNotice } from '../../components/ErrorNotice'
import { PRIORITY, type SlaValue } from '../../components/tokens'
import { useAuth } from '../auth/AuthProvider'
import { pushToast } from '../../lib/toast'
import { fromApi, SEVERITY_WEB, STATUS_WEB, WORKFLOW_WEB } from '../cases/adapter'
import { useCase, useCaseAction, useCases, useCreateDraft, type CaseDetail, type CaseOut } from '../cases/api'
import { alarmPrimaryAction, byPriority, displayStatus, isCritical, isSlaBreach, slaRemaining, type SlaKind } from '../cases/domain'
import { formatTime } from '../cases/labels'
import { CaseWorkspace } from '../site-medic/SiteMedicPage'
import { NewCaseDialog } from './NewCaseDialog'
import { TABS, TabBody, type Tab } from './tabs'

type Filter = 'All' | 'New' | 'Need Review' | 'Info Returned' | 'Pending Information' | 'Escalated' | 'In Progress' | 'Evacuation' | 'Resolved' | 'Closed' | 'SLA Breach' | 'Critical'
type Sort = 'Priority' | 'Severity' | 'SLA' | 'Newest' | 'Oldest'
const QUICK: Filter[] = ['Need Review', 'Critical', 'Info Returned', 'SLA Breach']

/** Web-label view of a queue row, for the domain rules (critical, SLA, sort). */
const view = (c: CaseOut) => ({
  status: STATUS_WEB[c.operational_status],
  workflow: WORKFLOW_WEB[c.workflow],
  priority: c.priority_code,
  severity: SEVERITY_WEB[c.severity_code],
  infoReturnedAt: c.info_returned_at,
  createdAt: c.created_at,
  updatedAt: c.updated_at,
  clinical: { submitted: c.clinical_submitted_at != null },
})
const minSla = (c: CaseOut, now: number) => Math.min(...(['response', 'review', 'decision', 'evac', 'handover'] as SlaKind[]).map((k) => slaRemaining(view(c), k, now)))

function matches(f: Filter, c: CaseOut, now: number): boolean {
  const v = view(c)
  switch (f) {
    case 'All':
      return true
    case 'New':
      return v.status === 'New' && !v.infoReturnedAt
    case 'Need Review':
      return v.status === 'New' || v.status === 'Assigned'
    case 'Info Returned':
      return !!v.infoReturnedAt
    case 'Evacuation':
      return v.status === 'In Progress' && v.workflow === 'Evacuation Coordination'
    case 'SLA Breach':
      return isSlaBreach(v, now)
    case 'Critical':
      return isCritical(v)
    default:
      return v.status === f
  }
}
const SORTERS: Record<Sort, (now: number) => (a: CaseOut, b: CaseOut) => number> = {
  Priority: () => (a, b) => byPriority(view(a), view(b)),
  Severity: () => (a, b) => byPriority({ ...view(a), priority: 'P1' }, { ...view(b), priority: 'P1' }),
  SLA: (now) => (a, b) => minSla(a, now) - minSla(b, now),
  Newest: () => (a, b) => b.created_at.localeCompare(a.created_at),
  Oldest: () => (a, b) => a.created_at.localeCompare(b.created_at),
}

/** Time since `iso`, one unit only: "12m lalu", "5j lalu", "1h lalu" (menit/jam/hari). */
const ago = (iso: string, now: number) => {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000))
  if (m < 60) return `${m}m lalu`
  if (m < 1440) return `${Math.floor(m / 60)}j lalu`
  return `${Math.floor(m / 1440)}h lalu`
}

function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

const control = 'h-10 rounded-lg border border-input-line bg-white px-3 text-sm'
const card = 'rounded-[14px] border border-card-line bg-white p-4'

/** Left column "Case queue" (§6.3): submitted cases only (drafts never reach the API list). */
function CaseQueue({ selected, onOpen, onNew, now }: { selected: string | null; onOpen: (c: CaseOut) => void; onNew?: () => void; now: number }) {
  const cases = useCases('', '')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const [quick, setQuick] = useState<Filter | null>(null)
  const [sort, setSort] = useState<Sort>('Priority')
  const base = cases.rows.filter((c) => c.submitted_at)
  const drafts = cases.rows.filter((c) => !c.submitted_at) // own unsent drafts (ACS-01); the API shows no one else's
  const needle = q.trim().toLowerCase()
  const rows = base
    .filter((c) => !needle || `${c.patient_name ?? ''} ${c.case_no} ${c.site_name ?? ''}`.toLowerCase().includes(needle))
    .filter((c) => matches(filter, c, now) && (!quick || matches(quick, c, now)))
    .sort(SORTERS[sort](now))

  return (
    <ResizableAside id="case-queue" label="Case queue" defaultWidth={340} className={card}>
      <h2 id="queue-title" className="flex items-center gap-2 font-semibold">
        Case queue <span className="rounded-full bg-chip px-2 text-xs">{base.length}</span>
      </h2>
      {onNew && (
        <button type="button" onClick={onNew} className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">
          + New Emergency Case
        </button>
      )}
      {drafts.length > 0 && (
        <ul aria-label="Draft saya" className="flex flex-col gap-1.5">
          {drafts.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-current={c.id === selected ? 'true' : undefined}
                onClick={() => onOpen(c)}
                className={`w-full rounded-lg border border-dashed border-input-line px-3 py-2 text-left text-sm ${c.id === selected ? 'bg-[#EAF6F2]' : 'bg-white hover:bg-page'}`}
              >
                <span className="font-semibold">{c.patient_name || 'Untitled patient'}</span>
                <span className="block font-mono text-xs text-label">{c.case_no} · Draft</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <input aria-label="Cari case" placeholder="Cari nama, case, site…" value={q} onChange={(e) => setQ(e.target.value)} className={control} />
      <div className="grid grid-cols-2 gap-2">
        <select aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className={control}>
          {(['All', 'New', 'Need Review', 'Info Returned', 'Pending Information', 'Escalated', 'In Progress', 'Evacuation', 'Resolved', 'Closed', 'SLA Breach', 'Critical'] as Filter[]).map((f) => (
            <option key={f}>{f}</option>
          ))}
        </select>
        <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={control}>
          {(Object.keys(SORTERS) as Sort[]).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {QUICK.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={quick === k}
            onClick={() => setQuick(quick === k ? null : k)}
            className={`h-8 rounded-full border px-3 text-xs font-semibold ${quick === k ? 'border-primary bg-primary text-white' : 'border-input-line bg-white'}`}
          >
            {k} ({base.filter((c) => matches(k, c, now)).length})
          </button>
        ))}
      </div>
      <ErrorNotice error={cases.error} />
      <ul className="flex flex-col gap-2">
        {rows.map((c) => {
          const breach = isSlaBreach(view(c), now)
          return (
            <li key={c.id}>
              <button
                type="button"
                aria-current={c.id === selected ? 'true' : undefined}
                onClick={() => onOpen(c)}
                className={`w-full rounded-lg border border-l-4 px-3 py-2 text-left ${PRIORITY[c.priority_code].edge} ${c.id === selected ? 'border-[#5FB5A3] bg-[#EAF6F2]' : 'border-soft-line bg-white hover:bg-page'}`}
              >
                <span className="flex items-start justify-between gap-2">
                  <span title={c.patient_name || undefined} className="line-clamp-2 min-w-0 text-[13px] leading-tight font-semibold break-words">{c.patient_name || 'Untitled patient'}</span>
                  <span className="flex shrink-0 gap-1">
                    <PriorityBadge priority={c.priority_code} />
                    <StatusBadge status={displayStatus(view(c))} short />
                  </span>
                </span>
                <span className="mt-1 flex justify-between gap-2 text-[11px] text-label">
                  <span className="truncate">
                    <span className="font-mono">{c.case_no}</span> · {c.site_name || '—'}
                  </span>
                  <span className={breach ? 'font-semibold text-red-text' : ''}>{ago(c.created_at, now)}</span>
                </span>
              </button>
            </li>
          )
        })}
        {!cases.isPending && rows.length === 0 && <li className="text-sm text-label">Tidak ada case.</li>}
      </ul>
    </ResizableAside>
  )
}

/** 5 SLA chips (§4): done once Resolved/Closed. */
export function slaChips(d: CaseDetail, now: number): SlaValue[] {
  const v = view(d)
  const done = d.operational_status === 'RESOLVED' || d.operational_status === 'CLOSED'
  return (
    [
      ['Response', 'response'],
      ['Review', 'review'],
      ['Decision', 'decision'],
      ['Evac', 'evac'],
      ['Handover', 'handover'],
    ] as const
  ).map(([key, kind]) => ({ key, minutesLeft: slaRemaining(v, kind, now), done }))
}

/** `/alarm-center?case=` (HANDOFF §6.3). Opening a NEW case claims it (A5, HANDOFF §9). */
export function AlarmCenterPage() {
  const [params, setParams] = useSearchParams()
  const selected = params.get('case')
  const [tab, setTab] = useState<Tab>('Summary')
  const detail = useCase(selected)
  const act = useCaseAction()
  const now = useNow()
  const claimed = useRef<string | null>(null)
  // ACS-01: the account also holds the Site Medic role -> it may start a case itself.
  const { session } = useAuth()
  const canStartCase = !!session?.contexts.some((x) => x.role_code === 'SITE_MEDIC')
  const [newOpen, setNewOpen] = useState(false)
  const create = useCreateDraft()

  const claim = (id: string) => {
    claimed.current = id
    act.mutate(
      { caseId: id, body: { action: 'CLAIM' } },
      {
        onSuccess: () => pushToast('Case di-claim (Assigned).'),
        onError: (e) => pushToast(e instanceof ApiError && e.code === 'CASE_ALREADY_CLAIMED' ? 'Case sudah diambil operator lain.' : 'Claim gagal.'),
      },
    )
  }
  function open(c: CaseOut) {
    setParams({ case: c.id })
    setTab('Summary')
    if (c.operational_status === 'NEW') claim(c.id)
  }

  const d = detail.data
  const c = useMemo(() => (d ? fromApi(d, d.doctor?.full_name) : null), [d])
  const primary = c ? alarmPrimaryAction(c) : null
  const runPrimary = () => {
    if (!d || !c) return
    if (c.status === 'New') claim(d.id)
    else if (c.status === 'Escalated') pushToast('Menunggu Clinical Decision dari dokter.')
    else if (c.status === 'In Progress') setTab('Evacuation & Referral')
    else setTab('Alarm Center Review')
  }

  return (
    <div className="flex flex-col gap-4">
      <DeviceTodo title="Live monitor" description="Bar live monitor (klinik, bed, pasien, alarm, waktu sinkron) menunggu integrasi Contec HL7." />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <CaseQueue selected={selected} onOpen={open} onNew={canStartCase ? () => setNewOpen(true) : undefined} now={now} />
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <ErrorNotice error={detail.error} />
          {!d || !c ? (
            <p className={`${card} text-sm text-label`}>Pilih incident dari antrian untuk membuka Emergency Case workspace.</p>
          ) : !d.submitted_at ? (
            // Own draft (ACS-02): the full Site Medic form; submitting claims it, then the AC tabs take over.
            <CaseWorkspace key={d.id} detail={d} onDeleted={() => setParams({})} />
          ) : (
            <>
              <CaseHeader
                caseNumber={d.case_no}
                title={d.patient?.name || 'Untitled patient'}
                subtitle={`${d.geo?.site_name || 'No site yet'} · ${d.classification_code} · Workflow ${c.workflow}`}
                status={displayStatus(c)}
                priority={c.priority}
                severity={c.severity}
                workflow={c.workflow}
                sla={slaChips(d, now)}
                meta={
                  <>
                    <p>Doctor: {d.doctor?.full_name ?? '—'}</p>
                    <p>Updated {formatTime(d.updated_at)}</p>
                  </>
                }
                action={
                  primary && (
                    <button
                      type="button"
                      onClick={runPrimary}
                      disabled={!primary.enabled || act.isPending}
                      className="h-10 rounded-lg bg-white px-4 text-sm font-semibold text-primary disabled:opacity-60"
                    >
                      {primary.label}
                    </button>
                  )
                }
              />
              <div role="tablist" aria-label="Workspace" className="flex gap-1 overflow-x-auto border-b border-soft-line">
                {TABS.map((t) => (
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
                <TabBody tab={tab} detail={d} state={c} now={now} />
              </div>
            </>
          )}
        </div>
      </div>
      {newOpen && (
        <NewCaseDialog
          pending={create.isPending}
          error={create.error}
          onCancel={() => setNewOpen(false)}
          onCreate={(vesselId) =>
            create.mutate(vesselId, {
              onSuccess: (x) => (setNewOpen(false), pushToast(`Draft ${x.case_no} dibuat.`), setParams({ case: x.id })),
            })
          }
        />
      )}
    </div>
  )
}
