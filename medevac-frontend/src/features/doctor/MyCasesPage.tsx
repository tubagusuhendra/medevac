import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { CaseDetail } from '../cases/CaseDetail'
import { ASSIGNMENT_LABEL, STATUS_LABEL, formatTime } from '../cases/labels'
import { useMyCases, useRespond, type DoctorAction, type MyCase } from './api'

const btn = 'h-9 rounded-md px-3 text-sm font-semibold whitespace-nowrap disabled:opacity-60'
const primary = `${btn} bg-action text-white hover:bg-action-hover`
const secondary = `${btn} border border-line bg-white text-ink hover:border-action`

// Next step of the consultation (sm-penugasan-dokter.png). Decline is only possible before accepting.
const NEXT: Record<string, { action: DoctorAction; label: string }> = {
  ASSIGNED: { action: 'ACCEPT', label: 'Terima' },
  ACCEPTED: { action: 'START_CONSULT', label: 'Mulai konsultasi' },
  IN_CONSULTATION: { action: 'COMPLETE', label: 'Selesai konsultasi' },
}
const ACTIVE = new Set(['ASSIGNED', 'ACCEPTED', 'IN_CONSULTATION'])

function Row({ m, selected, onOpen }: { m: MyCase; selected: boolean; onOpen: () => void }) {
  const respond = useRespond()
  const [declining, setDeclining] = useState(false)
  const a = m.assignment
  const next = NEXT[a.status]

  function decline(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const reason = (new FormData(e.currentTarget).get('reason') as string).trim()
    respond.mutate({ assignmentId: a.id, action: 'DECLINE', reason }, { onSuccess: () => setDeclining(false) })
  }

  return (
    <li className={`flex flex-col gap-3 border-t border-line-soft px-5 py-4 first:border-t-0 ${selected ? 'bg-info-bg' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" aria-pressed={selected} onClick={onOpen} className="text-left font-semibold text-action underline-offset-2 hover:underline">
          {m.case_no}
        </button>
        <span className="text-sm text-ink-soft">{m.vessel_name ?? 'Kapal belum terkonfirmasi'}</span>
        <span className="rounded-full bg-canvas px-2 py-0.5 text-xs font-semibold">{ASSIGNMENT_LABEL[a.status]}</span>
        <span className="text-xs text-muted">
          Ditugaskan {formatTime(a.assigned_at)}
          {m.case_status === 'CLOSED' && ` · kasus ${STATUS_LABEL.CLOSED.toLowerCase()}`}
        </span>
        <div className="flex-1" />
        {next && !declining && (
          <div className="flex gap-2">
            <button type="button" className={primary} disabled={respond.isPending} onClick={() => respond.mutate({ assignmentId: a.id, action: next.action })}>
              {next.label}{' '}
              <span className="sr-only">{m.case_no}</span>
            </button>
            {a.status === 'ASSIGNED' && (
              <button type="button" className={secondary} disabled={respond.isPending} onClick={() => setDeclining(true)}>
                Tolak{' '}
                <span className="sr-only">{m.case_no}</span>
              </button>
            )}
          </div>
        )}
      </div>
      {declining && (
        <form onSubmit={decline} aria-label={`Tolak ${m.case_no}`} className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <label htmlFor={`reason-${a.id}`} className="text-xs font-semibold text-ink-soft">
            Alasan menolak (wajib)
          </label>
          <textarea id={`reason-${a.id}`} name="reason" required maxLength={1000} rows={2} className="rounded-md border border-line bg-white px-3 py-2 text-sm" />
          <div className="flex justify-end gap-2">
            <button type="button" className={`${btn} text-muted`} onClick={() => setDeclining(false)}>
              Batal
            </button>
            <button type="submit" className={primary} disabled={respond.isPending}>
              Tolak penugasan
            </button>
          </div>
        </form>
      )}
      {respond.error ? <ErrorNotice error={respond.error} /> : null}
      {a.reason && a.status !== 'ASSIGNED' && <p className="text-xs text-muted">Alasan: {a.reason}</p>}
    </li>
  )
}

/** "Kasus saya" (Dokter). Shows only cases assigned to this doctor; clinical notes come with D8. */
export function MyCasesPage() {
  const cases = useMyCases()
  const [params, setParams] = useSearchParams()
  const selected = params.get('case')
  const rows = cases.data ?? []
  const active = rows.filter((m) => ACTIVE.has(m.assignment.status))
  const history = rows.filter((m) => !ACTIVE.has(m.assignment.status))
  const open = (id: string) => setParams({ case: id })

  const section = (title: string, list: MyCase[], empty: string) => (
    <section aria-labelledby={`h-${title}`} className="rounded-lg border border-line-soft bg-white">
      <h2 id={`h-${title}`} className="border-b border-line-soft px-5 py-3.5 text-base font-semibold">
        {title}
      </h2>
      {list.length === 0 ? (
        <p className="px-5 py-5 text-sm text-muted">{empty}</p>
      ) : (
        <ul>
          {list.map((m) => (
            <Row key={m.assignment.id} m={m} selected={m.assignment.case_id === selected} onOpen={() => open(m.assignment.case_id)} />
          ))}
        </ul>
      )}
    </section>
  )

  return (
    <div className="flex flex-col gap-6 min-[1360px]:flex-row min-[1360px]:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <h1 className="text-lg font-semibold">Kasus saya</h1>
        {cases.error ? <ErrorNotice error={cases.error} /> : null}
        {cases.isPending ? (
          <p role="status" className="text-sm text-muted">
            Memuat kasus…
          </p>
        ) : (
          <>
            {section('Perlu ditangani', active, 'Belum ada kasus yang ditugaskan kepada Anda.')}
            {history.length > 0 && section('Riwayat', history, '')}
          </>
        )}
      </div>
      {selected && <CaseDetail key={selected} caseId={selected} onClose={() => setParams({})} />}
    </div>
  )
}
