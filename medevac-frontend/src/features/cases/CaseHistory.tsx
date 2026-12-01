import { ErrorNotice } from '../../components/ErrorNotice'
import { useCaseEvents } from './api'
import { EVENT_LABEL, TIME_SOURCE_LABEL, formatTime } from './labels'

/**
 * Case history as its own card under the detail card (DetailKasus.html "Riwayat"). Newest last, by
 * event time; the entry time is shown only when it differs from the event time.
 */
export function CaseHistory({ caseId }: { caseId: string }) {
  const events = useCaseEvents(caseId)
  const list = events.data ?? []

  return (
    <section aria-labelledby="history-title" className="flex w-full min-w-0 flex-col gap-3 rounded-lg border border-line-soft bg-white p-5">
      <h2 id="history-title" className="text-lg font-semibold">
        Riwayat
      </h2>
      {events.error ? <ErrorNotice error={events.error} /> : null}
      {events.isPending && (
        <p role="status" className="text-sm text-muted">
          Memuat riwayat…
        </p>
      )}
      {events.isSuccess && list.length === 0 && <p className="text-sm text-muted">Belum ada riwayat.</p>}
      <ol className="flex flex-col gap-2.5 text-sm">
        {list.map((e) => (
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
    </section>
  )
}
