import { useEffect, useRef, useState } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useAuth } from '../auth/AuthProvider'
import { useCase, useCaseEvents, usePriorities } from './api'
import { CaseActions } from './CaseActions'
import { DoctorCard } from './DoctorCard'
import { PositionCard } from './PositionCard'
import { EVENT_LABEL, PRIORITY_CLASS, STATUS_LABEL, TIME_SOURCE_LABEL, elapsed, formatTime } from './labels'

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 font-medium">{children}</dd>
    </div>
  )
}

/** Ticks once a second only while the case is open; a closed case shows a fixed duration. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])
  return now
}

/** Right panel for the selected case (status, PIC, history, actions). Clinical content is not here. */
export function CaseDetail({ caseId, onClose }: { caseId: string; onClose: () => void }) {
  const { session } = useAuth()
  const detail = useCase(caseId)
  const events = useCaseEvents(caseId)
  const priorities = new Map((usePriorities().data ?? []).map((p) => [p.code, p.label]))
  const heading = useRef<HTMLHeadingElement>(null)
  const c = detail.data
  const now = useNow(!!c && !c.closed_at)

  // Move focus to the panel when another case is chosen, so keyboard and screen reader users follow.
  useEffect(() => {
    heading.current?.focus()
  }, [caseId, c?.id])

  return (
    <section
      aria-labelledby="detail-title"
      className="flex w-full max-w-2xl min-w-0 flex-col gap-4 rounded-lg border border-line-soft bg-white p-5 min-[1360px]:w-88 min-[1360px]:shrink-0 2xl:w-96"
    >
      <div className="flex items-start gap-3">
        <h2 id="detail-title" ref={heading} tabIndex={-1} className="flex-1 text-lg font-semibold">
          {c ? c.case_no : 'Detail kasus'}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="h-9 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action"
        >
          Tutup panel
        </button>
      </div>

      {detail.isPending && (
        <p role="status" className="text-sm text-muted">
          Memuat kasus…
        </p>
      )}
      {detail.error ? <ErrorNotice error={detail.error} /> : null}

      {c && (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <Fact label="Status">{STATUS_LABEL[c.operational_status]}</Fact>
            <Fact label="Prioritas">
              {c.priority_code ? (
                <span className={`rounded px-2 py-0.5 text-xs font-semibold ${PRIORITY_CLASS[c.priority_code] ?? 'bg-line-soft'}`}>
                  {priorities.get(c.priority_code) ?? c.priority_code}
                </span>
              ) : (
                'Belum ditetapkan'
              )}
            </Fact>
            <Fact label="Kapal">{c.vessel ? `${c.vessel.code}, ${c.vessel.name}` : 'Belum terkonfirmasi'}</Fact>
            <Fact label="PIC">{c.pic?.full_name ?? 'Belum ada'}</Fact>
            <Fact label="Laporan pertama">{c.reported_at ? formatTime(c.reported_at) : '—'}</Fact>
            <Fact label="Dibuka">{formatTime(c.created_at)}</Fact>
            {c.reported_at && (
              <Fact label={c.closed_at ? 'Durasi (berhenti saat ditutup)' : 'Durasi berjalan'}>
                <span className="tabular-nums">{elapsed(c.reported_at, now, c.closed_at)}</span>
              </Fact>
            )}
            {c.closed_at && <Fact label="Ditutup">{formatTime(c.closed_at)}</Fact>}
          </dl>

          <DoctorCard c={c} canAssign={session?.context?.role_code === 'ALARM_CENTER'} />

          <PositionCard caseId={c.id} position={c.position} canRecord={session?.context?.role_code === 'ALARM_CENTER' && !!c.vessel && c.operational_status !== 'CLOSED'} />

          {/* Case status actions belong to Alarm Center; the server refuses them for a doctor. */}
          {session?.context?.role_code === 'ALARM_CENTER' && <CaseActions c={c} />}

          <div>
            <h3 className="text-sm font-semibold">Riwayat</h3>
            {events.error ? <ErrorNotice error={events.error} /> : null}
            <ol className="mt-2 flex flex-col gap-2.5 text-sm">
              {(events.data ?? []).map((e) => (
                <li key={e.id} className="border-l-2 border-line-soft pl-3">
                  <p>
                    <span className="font-medium">{EVENT_LABEL[e.event_type] ?? e.event_type}</span>
                    {' oleh '}
                    {e.actor.full_name}
                  </p>
                  <p className="text-xs text-muted">
                    {formatTime(e.event_at)}
                    {e.time_source !== 'SYSTEM' && ` (${TIME_SOURCE_LABEL[e.time_source] ?? e.time_source})`}
                    {e.entered_at.slice(0, 16) !== e.event_at.slice(0, 16) && `, diinput ${formatTime(e.entered_at)}`}
                  </p>
                  {e.reason && <p className="mt-0.5 text-ink-soft">Alasan: {e.reason}</p>}
                </li>
              ))}
            </ol>
          </div>
        </>
      )}
    </section>
  )
}
