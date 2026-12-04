import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { listPanelLayout } from '../../lib/listPanel'
import { useCases, useUnlinkedIntakes, type CaseStatus } from './api'
import { CallForm } from './CallForm'
import { CaseDetail } from './CaseDetail'
import { IntakeDetail } from './IntakeDetail'
import { STATUS_LABEL } from './labels'
import { QueueTable } from './QueueTable'

const FILTERS: (CaseStatus | '')[] = ['', 'NEW', 'ASSIGNED', 'PENDING_INFORMATION', 'ESCALATED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']
const control = 'h-9 rounded-md border border-line bg-white px-3 text-sm'

/** Layar 1 Alarm Center (docs/mockup-medsa/Main.html): case queue + record an incoming call. */
export function QueuePage() {
  const [status, setStatus] = useState<CaseStatus | ''>('')
  const [q, setQ] = useState('')
  const [actionError, setActionError] = useState<unknown>(null)
  // Selected case lives in the URL so reload and back/forward keep the panel.
  const [params, setParams] = useSearchParams()
  // `?case=` for a case, `?report=` for an unlinked report: one panel at a time.
  const selected = params.get('case')
  const report = params.get('report')
  const select = (id: string | null) => setParams(id ? { case: id } : {})
  const selectReport = (id: string) => setParams({ report: id })
  const search = q.trim()
  const cases = useCases(status, search)
  // Unlinked reports have no case number yet, so they only show when no search/other filter is set.
  const showIntakes = !search && (status === '' || status === 'NEW')
  const intakes = useUnlinkedIntakes(showIntakes)

  const rows = cases.rows
  const intakeRows = showIntakes ? intakes.rows : []
  const openReport = intakes.rows.find((r) => r.id === report)
  const waiting = rows.filter((c) => c.operational_status === 'NEW' && !c.pic).length
  const empty = !cases.isPending && !cases.error && rows.length === 0 && intakeRows.length === 0
  const error = actionError ?? cases.error ?? intakes.error
  const hasMore = cases.hasNextPage || (showIntakes && intakes.hasNextPage)
  const loadingMore = cases.isFetchingNextPage || intakes.isFetchingNextPage
  const loadMore = () => {
    if (cases.hasNextPage) void cases.fetchNextPage()
    if (showIntakes && intakes.hasNextPage) void intakes.fetchNextPage()
  }

  return (
    <div className={listPanelLayout}>
      <section aria-labelledby="queue-title" className="min-w-0 flex-1 rounded-lg border border-line-soft bg-white">
        <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-5 py-4">
          <h1 id="queue-title" className="text-lg font-semibold">
            Antrean kasus
          </h1>
          {waiting > 0 && (
            <span className="rounded-full bg-danger-bg px-2 py-0.5 text-xs font-semibold text-danger">
              {waiting} menunggu PIC
            </span>
          )}
          <div className="flex-1" />
          <label htmlFor="q" className="sr-only">
            Cari no. kasus
          </label>
          <input
            id="q"
            type="search"
            placeholder="Cari no. kasus"
            className={`${control} w-full sm:w-56`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select
            aria-label="Filter status"
            className={`${control} w-full sm:w-44`}
            value={status}
            onChange={(e) => setStatus(e.target.value as CaseStatus | '')}
          >
            {FILTERS.map((s) => (
              <option key={s} value={s}>
                {s ? STATUS_LABEL[s] : 'Semua status'}
              </option>
            ))}
          </select>
        </div>

        {error ? (
          <div className="px-5 pt-4">
            <ErrorNotice error={error} />
          </div>
        ) : null}

        {/* relative: keeps absolutely positioned sr-only text inside the scroll box */}
        <div className="relative overflow-x-auto">
          <QueueTable
            cases={rows}
            intakes={intakeRows}
            selected={selected ?? report}
            onSelect={(id) => (intakeRows.some((r) => r.id === id) ? selectReport(id) : select(id))}
            onError={setActionError}
            narrow={!!(selected || report)}
          />
          {cases.isPending && (
            <p role="status" className="px-5 py-6 text-sm text-muted">
              Memuat antrean…
            </p>
          )}
          {empty && (
            <p role="status" className="px-5 py-6 text-sm text-muted">
              {search || status ? 'Tidak ada kasus yang cocok dengan filter.' : 'Belum ada kasus atau laporan masuk.'}
            </p>
          )}
        </div>
        {rows.length + intakeRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-t border-line-soft px-5 py-3">
            <p role="status" className="text-sm text-muted">
              {rows.length} kasus{intakeRows.length > 0 ? `, ${intakeRows.length} laporan belum tertaut` : ''} ditampilkan
              {hasMore ? '' : ' (semua)'}
            </p>
            {hasMore && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="h-9 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action disabled:opacity-60"
              >
                {loadingMore ? 'Memuat…' : 'Muat lebih banyak'}
              </button>
            )}
          </div>
        )}
        <p className="border-t border-line-soft px-5 py-3 text-xs text-muted">
          Durasi dihitung dari waktu laporan dan tidak diulang saat ganti shift atau ganti PIC.
        </p>
      </section>

      {selected ? (
        <CaseDetail key={selected} caseId={selected} onClose={() => select(null)} />
      ) : openReport ? (
        <IntakeDetail key={openReport.id} r={openReport} onClose={() => select(null)} onOpened={(id) => select(id)} />
      ) : (
        <CallForm onSaved={() => setActionError(null)} />
      )}
    </div>
  )
}
