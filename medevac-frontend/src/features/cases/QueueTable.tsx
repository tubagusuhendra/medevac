import { useEffect, useState } from 'react'
import { useCaseAction, useOpenCase, usePriorities, useVessels, type CaseOut, type IntakeOut } from './api'
import { CHANNEL_LABEL, PRIORITY_CLASS, STATUS_LABEL, elapsed } from './labels'

const control = 'h-9 rounded-md border border-line bg-white px-3 text-sm'
const btn = 'h-9 rounded-md px-3 text-sm font-semibold whitespace-nowrap disabled:opacity-60'
const primary = `${btn} bg-action text-white hover:bg-action-hover`
const secondary = `${btn} border border-line bg-white text-ink hover:border-action`
const cell = 'px-2 py-3 align-middle'
const first = 'py-3 pr-2 pl-5 text-left whitespace-nowrap'
const last = 'py-3 pr-5 pl-2 text-right'
const none = <span className="text-muted">—</span>

/** Ticks once a second; kept inside the table so the call form does not re-render with it. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

function VesselPicker({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const vessels = useVessels()
  return (
    <select aria-label={label} className={control} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Belum diketahui</option>
      {vessels.data?.map((v) => (
        <option key={v.id} value={v.id}>
          {v.code}, {v.name}
        </option>
      ))}
    </select>
  )
}

type RowProps<T> = { row: T; now: number; onError: (e: unknown) => void }

/** Unlinked report: confirm the vessel, then open (and claim) a case in one request. */
function IntakeRow({ row: r, now, onError }: RowProps<IntakeOut>) {
  const [vessel, setVessel] = useState(r.vessel?.id ?? '')
  const open = useOpenCase()
  const name = `Laporan ${CHANNEL_LABEL[r.channel] ?? r.channel}${r.callback_phone ? ` ${r.callback_phone}` : ''}`
  return (
    <tr className="border-t border-line-soft">
      <th scope="row" className={`${first} font-semibold text-muted`}>
        Laporan {CHANNEL_LABEL[r.channel] ?? r.channel}
        {r.callback_phone && <span className="block text-xs font-normal">{r.callback_phone}</span>}
      </th>
      <td className={cell}>
        <VesselPicker label={`Kapal untuk ${name}`} value={vessel} onChange={setVessel} />
        {!r.vessel && <span className="mt-1 block text-xs font-semibold text-warn">Kapal belum terkonfirmasi</span>}
      </td>
      <td className={cell}>{none}</td>
      <td className={cell}>Laporan masuk</td>
      <td className={cell}>{none}</td>
      <td className={`${cell} text-right font-semibold text-warn tabular-nums`}>{elapsed(r.reported_at, now)}</td>
      <td className={last}>
        <button
          type="button"
          className={primary}
          disabled={open.isPending}
          onClick={() => open.mutate({ intakeId: r.id, vesselId: vessel || null, claim: !!vessel }, { onError })}
        >
          {vessel ? 'Buka dan ambil' : 'Buka kasus'}{' '}
          <span className="sr-only">dari {name}</span>
        </button>
      </td>
    </tr>
  )
}

function CaseRow({ row: c, now, onError, priority }: RowProps<CaseOut> & { priority?: string }) {
  const [vessel, setVessel] = useState('')
  const act = useCaseAction()
  const s = c.operational_status
  const waiting = s === 'NEW_REPORT' || s === 'AWAITING_PIC'
  const run = (body: Parameters<typeof act.mutate>[0]['body']) => act.mutate({ caseId: c.id, body }, { onError })

  return (
    <tr className={`border-t border-line-soft ${s === 'AWAITING_PIC' ? 'bg-warn-bg' : ''}`}>
      <th scope="row" className={`${first} font-semibold`}>
        {c.case_no}
      </th>
      <td className={cell}>
        {c.vessel ? (
          `${c.vessel.code}, ${c.vessel.name}`
        ) : (
          <VesselPicker label={`Kapal untuk ${c.case_no}`} value={vessel} onChange={setVessel} />
        )}
      </td>
      <td className={cell}>
        {c.priority_code ? (
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${PRIORITY_CLASS[c.priority_code] ?? 'bg-line-soft'}`}>
            {priority ?? c.priority_code}
          </span>
        ) : (
          none
        )}
      </td>
      <td className={cell}>{STATUS_LABEL[s]}</td>
      <td className={cell}>{c.pic?.full_name ?? none}</td>
      <td className={`${cell} text-right tabular-nums ${waiting ? 'font-semibold text-warn' : ''}`}>
        {c.reported_at ? elapsed(c.reported_at, now) : '—'}
      </td>
      <td className={last}>
        {s === 'AWAITING_PIC' && (
          <button type="button" className={primary} disabled={act.isPending} onClick={() => run({ action: 'CLAIM' })}>
            Ambil kasus{' '}
            <span className="sr-only">{c.case_no}</span>
          </button>
        )}
        {s === 'NEW_REPORT' && (
          <button
            type="button"
            className={secondary}
            disabled={act.isPending || !vessel}
            onClick={() => run({ action: 'VERIFY_VESSEL', vessel_id: vessel })}
          >
            Konfirmasi kapal{' '}
            <span className="sr-only">{c.case_no}</span>
          </button>
        )}
      </td>
    </tr>
  )
}

export function QueueTable({
  cases,
  intakes,
  onError,
}: {
  cases: CaseOut[]
  intakes: IntakeOut[]
  onError: (e: unknown) => void
}) {
  const now = useNow()
  const priorities = new Map((usePriorities().data ?? []).map((p) => [p.code, p.label]))
  const head = 'px-2 py-2.5 font-semibold'
  return (
    <table className="w-full min-w-180 border-collapse text-sm">
      <caption className="sr-only">Kasus dan laporan dalam cakupan Anda</caption>
      <thead>
        <tr className="text-left text-xs text-muted">
          <th scope="col" className={`${head} pl-5`}>No. kasus</th>
          <th scope="col" className={head}>Kapal</th>
          <th scope="col" className={head}>Prioritas</th>
          <th scope="col" className={head}>Status</th>
          <th scope="col" className={head}>PIC</th>
          <th scope="col" className={`${head} text-right`}>Durasi</th>
          <th scope="col" className={`${head} pr-5`}>
            <span className="sr-only">Aksi</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {cases.map((c) => (
          <CaseRow key={c.id} row={c} now={now} onError={onError} priority={priorities.get(c.priority_code ?? '')} />
        ))}
        {intakes.map((r) => (
          <IntakeRow key={r.id} row={r} now={now} onError={onError} />
        ))}
      </tbody>
    </table>
  )
}
