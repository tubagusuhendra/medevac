import { useEffect, useRef, useState } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import { pushToast } from '../../lib/toast'
import { useOpenCase, usePriorities, useVessels, type IntakeOut } from './api'
import { CHANNEL_LABEL, formatTime } from './labels'

const CONDITION: Record<string, string> = { CRITICAL: 'Gawat', NEEDS_DOCTOR: 'Butuh dokter', STABLE: 'Stabil' }
const INCIDENT: Record<string, string> = { INJURY: 'Cedera', ILLNESS: 'Sakit', POISONING: 'Keracunan', OTHER: 'Lainnya' }
const field = 'block h-10 w-full rounded-md border border-line bg-white px-3 text-sm'
const label = 'mb-1.5 block text-xs font-semibold text-ink-soft'

function Fact({ k, v }: { k: string; v: string | null | undefined }) {
  return (
    <div>
      <dt className="text-xs text-muted">{k}</dt>
      <dd className="mt-0.5 font-medium break-words">{v || '—'}</dd>
    </div>
  )
}

/**
 * Right panel for an unlinked report (SPEC §15 "Masuk antrean"): what was reported, then open a case
 * from it. On success the panel switches to the new case and a toast names it, so the row leaving
 * the "laporan" part of the queue never reads as "it vanished".
 */
export function IntakeDetail({ r, onClose, onOpened }: { r: IntakeOut; onClose: () => void; onOpened: (caseId: string) => void }) {
  const [vessel, setVessel] = useState(r.vessel?.id ?? '')
  const [priority, setPriority] = useState('')
  const vessels = useVessels()
  const priorities = usePriorities()
  const open = useOpenCase()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [r.id])

  const submit = (claim: boolean) =>
    open.mutate(
      { intakeId: r.id, vesselId: vessel || null, claim, priority: priority || null },
      {
        onSuccess: (c) => {
          pushToast(`Laporan ${r.report_no} sudah menjadi kasus ${c.case_no}.`)
          onOpened(c.id)
        },
      },
    )

  return (
    <section
      aria-labelledby="intake-title"
      className="flex w-full max-w-2xl min-w-0 flex-col gap-4 rounded-lg border border-line-soft bg-white p-5 min-[1360px]:sticky min-[1360px]:top-6 min-[1360px]:max-h-[calc(100dvh-3rem)] min-[1360px]:overflow-y-auto min-[1360px]:w-88 min-[1360px]:shrink-0 2xl:w-104 min-[1920px]:w-120"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="intake-title" ref={heading} tabIndex={-1} className="text-lg font-semibold whitespace-nowrap">
            {r.report_no}
          </h2>
          <p className="text-sm text-muted">Laporan {CHANNEL_LABEL[r.channel] ?? r.channel}, belum menjadi kasus</p>
        </div>
        <button type="button" onClick={onClose} className="h-9 shrink-0 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action">
          Tutup panel
        </button>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <Fact k="Pasien" v={r.patient_hint || 'Belum diketahui'} />
        <Fact k="Kondisi" v={r.condition ? CONDITION[r.condition] : null} />
        <Fact k="Pelapor" v={r.reporter_name || r.reporter.full_name} />
        <Fact k="Nomor balik" v={r.callback_phone} />
        <Fact k="Jenis kejadian" v={r.incident_types.map((t) => INCIDENT[t] ?? t).join(', ')} />
        <Fact k="Diterima" v={formatTime(r.received_at)} />
        <div className="col-span-2">
          <Fact k="Keluhan" v={r.complaint} />
        </div>
      </dl>

      <div className="flex flex-col gap-3 border-t border-line-soft pt-4">
        <h3 className="text-sm font-semibold">Buka kasus</h3>
        <div>
          <label htmlFor="intake-vessel" className={label}>
            Kapal
          </label>
          <select id="intake-vessel" className={field} value={vessel} onChange={(e) => setVessel(e.target.value)}>
            <option value="">Belum diketahui</option>
            {vessels.data?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.code}, {v.name}
              </option>
            ))}
          </select>
          {!r.vessel && <p className="mt-1 text-xs font-semibold text-warn">Kapal belum terkonfirmasi. Pilih setelah dikonfirmasi dengan pelapor.</p>}
        </div>
        <div>
          <label htmlFor="intake-priority" className={label}>
            Prioritas awal
          </label>
          <select id="intake-priority" className={field} value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="">Belum ditetapkan</option>
            {priorities.data?.map((p) => (
              <option key={p.code} value={p.code}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {open.error ? <ErrorNotice error={open.error} /> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={open.isPending} onClick={() => submit(false)} className="h-10 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action disabled:opacity-60">
            Buka kasus
          </button>
          <button
            type="button"
            disabled={open.isPending || !vessel}
            onClick={() => submit(true)}
            className="h-10 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60"
          >
            Buka dan ambil
          </button>
        </div>
      </div>
    </section>
  )
}
