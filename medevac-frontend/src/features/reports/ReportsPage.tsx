import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useDeferredValue, useMemo, useState, type ReactNode } from 'react'
import { ApiError, api, unwrap, unwrapPage, type Page } from '../../api/client'
import type { components } from '../../api/schema'
import { DataTable } from '../../components/DataTable'
import { ErrorNotice } from '../../components/ErrorNotice'
import { PRIORITY, STATUS, type DisplayStatus, type Priority } from '../../components/tokens'
import { useVessels } from '../cases/api'
import { formatTime } from '../cases/labels'

const STATUS_LABEL: Record<string, DisplayStatus> = {
  NEW: 'New', ASSIGNED: 'Assigned', PENDING_INFORMATION: 'Pending Information', ESCALATED: 'Escalated',
  IN_PROGRESS: 'In Progress', RESOLVED: 'Resolved', CLOSED: 'Closed',
} // prettier-ignore

function useReport<T>(path: string, params: Record<string, string | undefined>) {
  return useQuery({
    queryKey: ['reports', path, params],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one tiny generic fetcher for 5 endpoints, not worth a schema import each
    queryFn: () => unwrap((api.GET as any)(path, { params: { query: params } })) as Promise<T>,
  })
}

const PAGE_SIZE = 50

/** One report table, cursor-paged; `total` = rows matching the filter on the server (all pages). */
function useReportPages<T>(path: string, params: Record<string, string | undefined>) {
  const query = useInfiniteQuery({
    queryKey: ['reports', path, params],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same tiny generic fetcher as useReport
      unwrapPage((api.GET as any)(path, { params: { query: { ...params, limit: PAGE_SIZE, cursor: pageParam } } })) as Promise<Page<T>>,
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
  })
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.rows) ?? [], [query.data])
  return { ...query, rows, total: query.data?.pages[0]?.total }
}

type Pages = { rows: unknown[]; total: number | undefined; hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown }

/** Section title with "shown of total" and the load-more button under the table. */
function ReportSection({ title, q, data, onExport, children }: { title: string; q: string; data: Pages; onExport: () => void; children: ReactNode }) {
  return (
    <section className={card}>
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        {title}
        <span className="rounded-full bg-chip px-2 text-xs">{data.total ?? '…'}</span>
        {q && <span className="text-xs font-normal text-label">hasil cari "{q}"</span>}
        <button type="button" onClick={onExport} aria-label={`Export Excel ${title}`} className={`${btn} ml-auto h-8 px-3 text-xs`}>
          Excel
        </button>
      </h2>
      {children}
      {data.hasNextPage && (
        <button type="button" onClick={() => data.fetchNextPage()} disabled={data.isFetchingNextPage} className={`${btn} mt-3`}>
          {data.isFetchingNextPage ? 'Memuat…' : `Muat lebih banyak (${data.rows.length} dari ${data.total ?? '?'})`}
        </button>
      )}
    </section>
  )
}

type Summary = { total: number; new: number; pending_information: number; escalated: number; resolved: number; closed: number; critical_p1: number; evacuations_running: number }
type CaseRow = { case_no: string; patient_name: string | null; nip: string | null; site_name: string | null; facility_type: string | null; classification_code: string; priority_code: Priority; severity_code: string; operational_status: string; assigned_doctor: string | null; alarm_decision: string | null; hospital: string | null; created_at: string; closed_at: string | null }
type EvacRow = { case_no: string; evacuation_type: string | null; evacuation_status: string; from_location: string | null; hospital: string | null; eta: string | null; handover_at: string | null }
type RefRow = { case_no: string; patient_name: string | null; hospital: string | null; hospital_contact: string | null; evacuation_status: string; handover_at: string | null }

const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg border border-input-line bg-white px-4 text-sm font-semibold hover:border-primary'

function printReport(format: 'PDF' | 'PRINT') {
  void api.POST('/v1/reports/export', { body: { report: 'cases', format } })
  window.print()
}

type XlsxReport = 'summary' | 'cases' | 'evacuations' | 'referrals'

/** RX-01: the server builds the file from the same filter + search (all rows) and audits it. */
async function downloadXlsx(report: XlsxReport, query: Record<string, string | undefined>) {
  const { data, error, response } = await api.GET('/v1/reports/export/{report}', {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- query values are the screen's own filter strings
    params: { path: { report }, query: query as any },
    parseAs: 'blob',
  })
  if (!response.ok || !data) {
    const env = error as { error?: components['schemas']['ErrorBody']; request_id?: string } | undefined
    throw new ApiError(response.status, env?.error, env?.request_id ?? response.headers.get('x-request-id') ?? '-')
  }
  const name = /filename\*=UTF-8''([^;]+)/.exec(response.headers.get('content-disposition') ?? '')?.[1]
  const url = URL.createObjectURL(data as Blob)
  Object.assign(document.createElement('a'), { href: url, download: decodeURIComponent(name ?? `${report}.xlsx`) }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** `/reports` (HANDOFF §6.6): KPI + tables, filters; Excel per table/KPI from the server (RX-01), PDF/Print = browser print.
 * shortcut: 8 of 14 KPI (no SLA Breach/Evacuations/averages) and no SLA Report table (RPT-05-07) —
 * those need per-stage timestamps `CaseReportRow` does not carry yet. Add when RPT-05..07 is built. */
export function ReportsPage() {
  const vessels = useVessels()
  const [vesselId, setVesselId] = useState('')
  const [priority, setPriority] = useState('')
  const [search, setSearch] = useState('')
  const q = useDeferredValue(search.trim())
  const params = { vessel_id: vesselId || undefined }
  const tableParams = { ...params, q: q || undefined }

  const summary = useReport<Summary>('/v1/reports/summary', params)
  const cases = useReportPages<CaseRow>('/v1/reports/cases', { ...tableParams, priority_code: priority || undefined })
  const evac = useReportPages<EvacRow>('/v1/reports/evacuations', tableParams)
  const refer = useReportPages<RefRow>('/v1/reports/referrals', tableParams)
  const [exportError, setExportError] = useState<unknown>(null)
  const [exporting, setExporting] = useState(false)
  function exportXlsx(report: XlsxReport, query: Record<string, string | undefined>) {
    setExporting(true)
    setExportError(null)
    downloadXlsx(report, query)
      .catch(setExportError)
      .finally(() => setExporting(false))
  }

  const kpi: [string, number | undefined][] = [
    ['Total', summary.data?.total],
    ['New', summary.data?.new],
    ['Pending Info', summary.data?.pending_information],
    ['Escalated', summary.data?.escalated],
    ['Resolved', summary.data?.resolved],
    ['Closed', summary.data?.closed],
    ['Critical P1', summary.data?.critical_p1],
    ['Evakuasi berjalan', summary.data?.evacuations_running],
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Laporan Medical Incident</h1>
          <p className="text-xs text-label">Reporting</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => printReport('PDF')} className={btn}>
            Export PDF
          </button>
          <button type="button" onClick={() => exportXlsx('summary', params)} disabled={exporting} className={btn}>
            {exporting ? 'Menyiapkan…' : 'Export Excel KPI'}
          </button>
          <button type="button" onClick={() => printReport('PRINT')} className={btn}>
            Print
          </button>
        </div>
      </div>

      <div className={`${card} flex flex-wrap gap-2`}>
        <select aria-label="Kapal" value={vesselId} onChange={(e) => setVesselId(e.target.value)} className="h-10 rounded-lg border border-input-line bg-white px-3 text-sm">
          <option value="">Semua kapal</option>
          {(vessels.data ?? []).map((v: { id: string; name: string }) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
        <select aria-label="Prioritas" value={priority} onChange={(e) => setPriority(e.target.value)} className="h-10 rounded-lg border border-input-line bg-white px-3 text-sm">
          <option value="">Semua prioritas</option>
          {(['P1', 'P2', 'P3', 'P4'] as const).map((p) => (
            <option key={p} value={p}>
              {PRIORITY[p].label}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Cari laporan"
          placeholder="Cari nomor case, nama, site…"
          maxLength={40}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-10 min-w-60 flex-1 rounded-lg border border-input-line bg-white px-3 text-sm"
        />
      </div>
      <ErrorNotice error={exportError ?? summary.error ?? cases.error ?? evac.error ?? refer.error} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {kpi.map(([k, v]) => (
          <div key={k} className={card}>
            <p className="label-caps">{k}</p>
            <p className="mt-1 text-2xl font-bold">{v ?? '—'}</p>
          </div>
        ))}
      </div>

      <ReportSection title="Case Report" q={q} data={cases} onExport={() => exportXlsx('cases', { ...tableParams, priority_code: priority || undefined })}>
        <DataTable
          caption="Case Report"
          rows={cases.rows}
          rowKey={(r) => r.case_no}
          columns={[
            { key: 'n', header: 'Case #', cell: (r) => r.case_no },
            { key: 'p', header: 'Patient', cell: (r) => r.patient_name ?? '—' },
            { key: 'nip', header: 'NIP', cell: (r) => r.nip ?? '—' },
            { key: 'l', header: 'Location', cell: (r) => r.site_name ?? '—' },
            { key: 'f', header: 'Facility', cell: (r) => r.facility_type ?? '—' },
            { key: 'c', header: 'Classification', cell: (r) => r.classification_code },
            { key: 'pr', header: 'Priority', cell: (r) => PRIORITY[r.priority_code].label },
            { key: 'sv', header: 'Severity', cell: (r) => r.severity_code },
            { key: 's', header: 'Status', cell: (r) => <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${STATUS[STATUS_LABEL[r.operational_status]]}`}>{STATUS_LABEL[r.operational_status]}</span> },
            { key: 'd', header: 'Assigned Doctor', cell: (r) => r.assigned_doctor ?? '—' },
            { key: 'ad', header: 'Alarm Decision', cell: (r) => r.alarm_decision ?? '—' },
            { key: 'h', header: 'Hospital', cell: (r) => r.hospital ?? '—' },
            { key: 'cr', header: 'Created', cell: (r) => formatTime(r.created_at) },
            { key: 'cl', header: 'Closed', cell: (r) => (r.closed_at ? formatTime(r.closed_at) : '—') },
          ]}
        />
      </ReportSection>

      <ReportSection title="Evacuation Report" q={q} data={evac} onExport={() => exportXlsx('evacuations', tableParams)}>
        <DataTable
          caption="Evacuation Report"
          rows={evac.rows}
          rowKey={(r) => r.case_no}
          columns={[
            { key: 'n', header: 'Case #', cell: (r) => r.case_no },
            { key: 't', header: 'Type', cell: (r) => r.evacuation_type ?? '—' },
            { key: 'f', header: 'From', cell: (r) => r.from_location ?? '—' },
            { key: 'h', header: 'Hospital', cell: (r) => r.hospital ?? '—' },
            { key: 'e', header: 'ETA', cell: (r) => r.eta ?? '—' },
            { key: 's', header: 'Status', cell: (r) => r.evacuation_status },
            { key: 'ho', header: 'Handover', cell: (r) => (r.handover_at ? formatTime(r.handover_at) : '—') },
          ]}
        />
      </ReportSection>

      <ReportSection title="Hospital Referral" q={q} data={refer} onExport={() => exportXlsx('referrals', tableParams)}>
        <DataTable
          caption="Hospital Referral"
          rows={refer.rows}
          rowKey={(r) => r.case_no}
          columns={[
            { key: 'n', header: 'Case #', cell: (r) => r.case_no },
            { key: 'p', header: 'Patient', cell: (r) => r.patient_name ?? '—' },
            { key: 'h', header: 'Hospital', cell: (r) => r.hospital ?? '—' },
            { key: 'c', header: 'Contact', cell: (r) => r.hospital_contact ?? '—' },
            { key: 's', header: 'Referral Status', cell: (r) => r.evacuation_status },
            { key: 'ho', header: 'Handover Time', cell: (r) => (r.handover_at ? formatTime(r.handover_at) : '—') },
          ]}
        />
      </ReportSection>
    </div>
  )
}
