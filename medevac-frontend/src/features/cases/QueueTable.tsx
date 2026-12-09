import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { RowMenu, type MenuItem } from '../../components/RowMenu'
import { onRowClick, selectedRow } from '../../lib/listPanel'
import { useCaseAction, usePriorities, type CaseOut, type IntakeOut } from './api'
import { ASSIGNMENT_LABEL, CHANNEL_LABEL, PRIORITY_CLASS, STATUS_LABEL, elapsed } from './labels'

const cell = 'px-1.5 py-3 align-middle'
const first = 'py-3 pr-1.5 pl-4 text-left whitespace-nowrap'
const last = 'py-3 pr-4 pl-1.5 text-right'
const none = <span className="text-muted">—</span>
const numberLink = 'font-semibold text-action underline-offset-2 hover:underline'

/** Ticks once a second; kept inside the table so the call form does not re-render with it. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

type RowProps<T> = { row: T; now: number; selected: boolean; onSelect: (id: string) => void }

/** Unlinked report: everything happens in the side panel (IntakeDetail); the row only summarises. */
function IntakeRow({ row: r, now, selected, onSelect }: RowProps<IntakeOut>) {
  const channel = CHANNEL_LABEL[r.channel] ?? r.channel
  return (
    <tr onClick={onRowClick(() => onSelect(r.id))} className={`cursor-pointer border-t border-line-soft hover:bg-canvas ${selected ? selectedRow : ''}`}>
      <th scope="row" className={`${first} font-semibold`}>
        <button type="button" aria-pressed={selected} onClick={() => onSelect(r.id)} className={numberLink}>
          {r.report_no}
        </button>
        <span className="block text-xs font-normal text-muted">Laporan {channel}</span>
        <span className="block text-xs font-normal">Pasien: {r.patient_hint || 'belum diketahui'}</span>
        <span className="block text-xs font-normal">
          Pelapor: {r.reporter_name || r.reporter.full_name}
          {r.callback_phone && `, ${r.callback_phone}`}
        </span>
      </th>
      <td className={cell}>
        {r.vessel ? `${r.vessel.code}, ${r.vessel.name}` : <span className="text-xs font-semibold text-warn">Kapal belum terkonfirmasi</span>}
      </td>
      <td className={cell}>{none}</td>
      <td className={`${cell} status-col`}>Laporan masuk</td>
      <td className={`${cell} pic-col`}>{none}</td>
      <td className={cell}>{none}</td>
      <td className={`${cell} text-right font-semibold text-warn tabular-nums`}>{elapsed(r.reported_at, now)}</td>
      <td className={last}>
        <RowMenu name={r.report_no} items={[{ label: 'Buka kasus…', onSelect: () => onSelect(r.id) }]} />
      </td>
    </tr>
  )
}

type CaseRowProps = RowProps<CaseOut> & { priority?: string; onError: (e: unknown) => void }

function CaseRow({ row: c, now, onError, priority, selected, onSelect }: CaseRowProps) {
  const act = useCaseAction()
  const s = c.operational_status
  const waiting = s === 'NEW_REPORT' || s === 'AWAITING_PIC'
  const items: MenuItem[] = [{ label: 'Lihat di panel', onSelect: () => onSelect(c.id) }]
  if (s === 'AWAITING_PIC') items.unshift({ label: 'Ambil kasus (saya)', disabled: act.isPending, onSelect: () => act.mutate({ caseId: c.id, body: { action: 'CLAIM' } }, { onError }) })
  if (s === 'NEW_REPORT') items.unshift({ label: 'Konfirmasi kapal…', onSelect: () => onSelect(c.id) })

  return (
    <tr onClick={onRowClick(() => onSelect(c.id))} className={`cursor-pointer border-t border-line-soft hover:bg-canvas ${selected ? selectedRow : s === 'AWAITING_PIC' ? 'bg-warn-bg' : ''}`}>
      <th scope="row" className={`${first} font-semibold`}>
        {/* The number goes to the full page; the rest of the row opens the side panel. */}
        <Link to={`/cases/${c.id}`} className={numberLink}>
          {c.case_no}
        </Link>
      </th>
      <td className={cell}>{c.vessel ? `${c.vessel.code}, ${c.vessel.name}` : <span className="text-xs font-semibold text-warn">Kapal belum terkonfirmasi</span>}</td>
      <td className={cell}>
        {c.priority_code ? (
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${PRIORITY_CLASS[c.priority_code] ?? 'bg-line-soft'}`}>{priority ?? c.priority_code}</span>
        ) : (
          none
        )}
      </td>
      <td className={`${cell} status-col`}>{STATUS_LABEL[s]}</td>
      <td className={`${cell} pic-col`}>{c.pic?.full_name ?? none}</td>
      <td className={cell}>
        {c.doctor ? (
          <>
            {c.doctor.full_name}
            <span className="block text-xs text-muted">{ASSIGNMENT_LABEL[c.doctor.status]}</span>
          </>
        ) : (
          none
        )}
      </td>
      <td className={`${cell} text-right tabular-nums ${waiting ? 'font-semibold text-warn' : ''}`}>{c.reported_at ? elapsed(c.reported_at, now, c.closed_at) : '—'}</td>
      <td className={last}>
        <RowMenu name={c.case_no} items={items} />
      </td>
    </tr>
  )
}

export function QueueTable({
  cases,
  intakes,
  selected,
  onSelect,
  onError,
  narrow,
}: {
  narrow: boolean
  cases: CaseOut[]
  intakes: IntakeOut[]
  selected: string | null
  onSelect: (id: string) => void
  onError: (e: unknown) => void
}) {
  const now = useNow()
  const priorities = new Map((usePriorities().data ?? []).map((p) => [p.code, p.label]))
  const head = 'px-1.5 py-2.5 font-semibold'
  return (
    // With the side panel open the PIC column is shown in the panel instead, until the screen is wide
    // (>= 1600 px: measured, the table needs ~880 px there). Status goes too below 1500 px; it is in the
    // panel as well. The doctor column stays: Alarm Center scans it for cases still waiting on a doctor.
    <table className={`w-full min-w-160 border-collapse text-sm ${narrow ? 'max-[1600px]:[&_.pic-col]:hidden max-[1500px]:[&_.status-col]:hidden' : ''}`}>
      <caption className="sr-only">Kasus dan laporan dalam cakupan Anda</caption>
      <thead>
        <tr className="text-left text-xs text-muted">
          <th scope="col" className={`${head} pl-4`}>No. kasus / laporan</th>
          <th scope="col" className={head}>Kapal</th>
          <th scope="col" className={head}>Prioritas</th>
          <th scope="col" className={`${head} status-col`}>Status</th>
          <th scope="col" className={`${head} pic-col`}>PIC</th>
          <th scope="col" className={head}>Dokter</th>
          <th scope="col" className={`${head} text-right`}>Durasi</th>
          <th scope="col" className={`${head} pr-4`}>
            <span className="sr-only">Aksi</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {/* Reports first: they are the newest work and still need someone to open a case. */}
        {intakes.map((r) => (
          <IntakeRow key={r.id} row={r} now={now} selected={r.id === selected} onSelect={onSelect} />
        ))}
        {cases.map((c) => (
          <CaseRow key={c.id} row={c} now={now} onError={onError} priority={priorities.get(c.priority_code ?? '')} selected={c.id === selected} onSelect={onSelect} />
        ))}
      </tbody>
    </table>
  )
}
