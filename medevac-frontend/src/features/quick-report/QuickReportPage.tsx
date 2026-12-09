import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { RowMenu } from '../../components/RowMenu'
import { listPanelLayout, onRowClick, selectedRow, sidePanel } from '../../lib/listPanel'
import { DesktopLayout } from '../../layouts/DesktopLayout'
import { MobileLayout } from '../../layouts/MobileLayout'
import { useIsPhone } from '../../lib/useIsPhone'
import { useAuth } from '../auth/AuthProvider'
import { formatTime } from '../cases/labels'
import { QuickReportForm } from './QuickReportForm'
import { reportState, useMyReports, useReport, type IntakeOut } from './api'

const CONDITION_LABEL: Record<string, string> = { CRITICAL: 'Gawat', NEEDS_DOCTOR: 'Butuh dokter', STABLE: 'Stabil' }

/**
 * Lapor Cepat (one menu item, docs/mockup-medsa/LaporCepat.html + Main.html's list-then-panel
 * shape): a list of the Site Medic's own reports with a "+ Lapor Cepat" button, newest 20 first.
 * On a browser the form opens in a right-hand panel next to the list, the same shape as the case
 * queue (`QueuePage` + `CaseDetail`, `?item=`). On a phone there is no room for both at once, so
 * opening a report replaces the list with the form full-screen.
 */
export function QuickReportPage() {
  return useIsPhone() ? <PhoneScreen /> : <DesktopScreen />
}

function useSelection() {
  const [params, setParams] = useSearchParams()
  const item = params.get('item')
  return { item, open: (id: string | null) => setParams(id ? { item: id } : {}) }
}

const cell = 'px-1.5 py-3 align-middle'
const first = 'py-3 pr-1.5 pl-4 text-left'

function ReportRow({ r, selected, onOpen }: { r: IntakeOut; selected: boolean; onOpen: () => void }) {
  return (
    <tr className={`cursor-pointer border-t border-line-soft hover:bg-canvas ${selected ? selectedRow : ''}`} onClick={onRowClick(onOpen)}>
      <th scope="row" className={`${first} font-semibold`}>
        <button type="button" aria-current={selected ? 'true' : undefined} onClick={onOpen} className="text-action underline-offset-2 hover:underline">
          {r.report_no}
        </button>
      </th>
      <td className={cell}>{r.patient_hint || <span className="text-muted">Belum diketahui</span>}</td>
      <td className={cell}>{r.condition ? CONDITION_LABEL[r.condition] : <span className="text-muted">—</span>}</td>
      <td className={cell}>
        <span className="rounded-full bg-canvas px-2 py-0.5 text-xs font-semibold">{reportState(r)}</span>
      </td>
      <td className={`${cell} truncate text-muted`}>
        {formatTime(r.received_at)}
        {r.edited_at && ', sudah diubah'}
      </td>
      <td className="py-2 pr-4 pl-1.5 text-right">
        <RowMenu name={r.report_no} items={[{ label: r.case_id || r.cancelled_at ? 'Lihat laporan' : 'Ubah atau batalkan', onSelect: onOpen }]} />
      </td>
    </tr>
  )
}

/** Read-only once Alarm Center opened a case or the reporter cancelled it (SPEC §15). */
function ReadOnlyReport({ r }: { r: IntakeOut }) {
  const row = (k: string, v: string | null | undefined) => (
    <div>
      <dt className="text-xs font-semibold text-muted">{k}</dt>
      <dd className="text-sm text-ink">{v || '—'}</dd>
    </div>
  )
  return (
    <div className="flex flex-col gap-4 p-5">
      <p role="status" className="rounded-lg border border-line-soft bg-canvas px-3 py-2.5 text-sm">
        {reportState(r)}. Laporan tidak bisa diubah lagi.
      </p>
      <dl className="flex flex-col gap-3">
        {row('Pasien', r.patient_hint)}
        {row('Keluhan', r.complaint)}
        {row('Dikirim', formatTime(r.received_at))}
        {r.cancelled_at && row('Alasan pembatalan', r.cancel_reason)}
      </dl>
    </div>
  )
}

/** Form or read-only body for one report; `undefined` id = new report. */
function ReportBody({ id, onDone }: { id: string | null; onDone: () => void }) {
  const isNew = id === 'new'
  const report = useReport(isNew ? undefined : id ?? undefined)
  if (isNew) return <QuickReportForm onDone={onDone} />
  if (report.isPending) {
    return (
      <p role="status" className="p-5 text-sm text-muted">
        Memuat laporan…
      </p>
    )
  }
  if (report.error || !report.data) return <ErrorNotice error={report.error} />
  const r = report.data
  return r.case_id || r.cancelled_at ? <ReadOnlyReport r={r} /> : <QuickReportForm report={r} onDone={onDone} />
}

function ReportList({ open, selected }: { open: (id: string) => void; selected: string | null }) {
  const reports = useMyReports()
  return (
    <>
      {reports.error ? <ErrorNotice error={reports.error} /> : null}
      {reports.isPending && (
        <p role="status" className="text-sm text-muted">
          Memuat laporan…
        </p>
      )}
      {reports.data && reports.rows.length === 0 && (
        <p role="status" className="text-sm text-muted">
          Belum ada laporan. Pilih “Lapor Cepat” untuk membuat yang pertama.
        </p>
      )}
      {reports.rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-120 border-collapse text-sm">
            <caption className="sr-only">Laporan saya</caption>
            <thead>
              <tr className="text-left text-xs text-muted">
                <th scope="col" className="px-1.5 py-2.5 pl-4 font-semibold">No. laporan</th>
                <th scope="col" className="px-1.5 py-2.5 font-semibold">Pasien</th>
                <th scope="col" className="px-1.5 py-2.5 font-semibold">Kondisi</th>
                <th scope="col" className="px-1.5 py-2.5 font-semibold">Status</th>
                <th scope="col" className="px-1.5 py-2.5 font-semibold">Dikirim</th>
                <th scope="col" className="py-2.5 pr-4 pl-1.5">
                  <span className="sr-only">Aksi</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {reports.rows.map((r) => (
                <ReportRow key={r.id} r={r} selected={r.id === selected} onOpen={() => open(r.id)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reports.rows.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-muted">
            {reports.rows.length} laporan ditampilkan{reports.hasNextPage ? '' : ' (semua)'}
          </p>
          {reports.hasNextPage && (
            <button
              type="button"
              onClick={() => reports.fetchNextPage()}
              disabled={reports.isFetchingNextPage}
              className="h-9 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action disabled:opacity-60"
            >
              {reports.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}
            </button>
          )}
        </div>
      )}
    </>
  )
}

/** Browser: list on the left, the open report's form or read-only facts in a right-hand panel. */
function DesktopScreen() {
  const { item, open } = useSelection()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [item])

  return (
    <DesktopLayout>
      <div className={listPanelLayout}>
        <section aria-labelledby="quick-report-title" className="min-w-0 flex-1 rounded-lg border border-line-soft bg-white p-5">
          <div className="mb-4 flex items-center gap-3">
            <h1 id="quick-report-title" className="flex-1 text-lg font-semibold">
              Lapor Cepat
            </h1>
            <button type="button" onClick={() => open('new')} className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover">
              + Lapor Cepat
            </button>
          </div>
          <ReportList open={open} selected={item} />
        </section>

        {item && (
          <section aria-labelledby="report-panel-title" className={sidePanel}>
            <div className="flex items-center gap-3 border-b border-line-soft px-5 py-4">
              <h2 id="report-panel-title" ref={heading} tabIndex={-1} className="flex-1 text-lg font-semibold">
                {item === 'new' ? 'Lapor Cepat baru' : 'Detail laporan'}
              </h2>
              <button type="button" onClick={() => open(null)} className="h-9 shrink-0 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action">
                Tutup panel
              </button>
            </div>
            <ReportBody id={item} onDone={() => open(null)} />
          </section>
        )}
      </div>
    </DesktopLayout>
  )
}

/** Phone: the list and the form cannot both fit, so opening a report replaces the list screen. */
function PhoneScreen() {
  const { session } = useAuth()
  const { item, open } = useSelection()
  const vessel = session?.context?.vessel_name ?? undefined

  if (item) {
    return (
      <MobileLayout title={item === 'new' ? 'Lapor Cepat' : 'Ubah laporan'} subtitle={vessel} actions={null}>
        <button type="button" onClick={() => open(null)} className="m-5 mb-0 inline-flex min-h-11 items-center text-sm font-semibold text-action underline underline-offset-2">
          ← Laporan saya
        </button>
        <ReportBody id={item} onDone={() => open(null)} />
      </MobileLayout>
    )
  }
  return (
    <MobileLayout
      title="Lapor Cepat"
      subtitle={vessel}
      actions={
        <button type="button" onClick={() => open('new')} className="h-13 w-full rounded-lg bg-action text-base font-bold text-white hover:bg-action-hover">
          + Buat laporan baru
        </button>
      }
    >
      <div className="p-5">
        <ReportList open={open} selected={null} />
      </div>
    </MobileLayout>
  )
}
