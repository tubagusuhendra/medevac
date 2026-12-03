import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useAuth } from '../auth/AuthProvider'
import { useCase, usePriorities } from './api'
import { CaseActions } from './CaseActions'
import { CaseHistory } from './CaseHistory'
import { DoctorCard } from './DoctorCard'
import { PositionCard } from './PositionCard'
import { PRIORITY_CLASS, STATUS_LABEL, elapsed, formatTime } from './labels'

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

/**
 * Right column for the selected case: the detail card (status, PIC, doctor, position, actions) and,
 * below it, the history card. Clinical content is not here.
 */
export function CaseDetail({ caseId, onClose }: { caseId: string; onClose: () => void }) {
  const { session } = useAuth()
  const detail = useCase(caseId)
  const priorities = new Map((usePriorities().data ?? []).map((p) => [p.code, p.label]))
  const heading = useRef<HTMLHeadingElement>(null)
  const c = detail.data
  const now = useNow(!!c && !c.closed_at)

  // Move focus to the panel when another case is chosen, so keyboard and screen reader users follow.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [caseId, c?.id])

  return (
    <div className="flex w-full max-w-2xl min-w-0 flex-col gap-6 min-[1360px]:sticky min-[1360px]:top-6 min-[1360px]:max-h-[calc(100dvh-3rem)] min-[1360px]:overflow-y-auto min-[1360px]:w-88 min-[1360px]:shrink-0 2xl:w-104 min-[1920px]:w-120">
      <section aria-labelledby="detail-title" className="flex min-w-0 flex-col gap-4 rounded-lg border border-line-soft bg-white p-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {/* nowrap: a case number split at its hyphens is unreadable */}
            <h2 id="detail-title" ref={heading} tabIndex={-1} className="text-lg font-semibold whitespace-nowrap">
              {c ? c.case_no : 'Detail kasus'}
            </h2>
            {c && (
              <Link
                to={`/cases/${c.id}`}
                className="mt-2 inline-flex h-9 items-center rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover"
              >
                Lihat detail kasus
              </Link>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 shrink-0 rounded-md border border-line bg-white px-3 text-sm font-semibold whitespace-nowrap hover:border-action"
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
          </>
        )}
      </section>
      <CaseHistory caseId={caseId} />
    </div>
  )
}
