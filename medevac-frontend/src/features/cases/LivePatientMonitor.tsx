import { useEffect, useId, useState } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import { age, useMonitorFeed } from './VitalRecordingPanel'
import { formatTime } from './labels'
import { VitalTrend } from './VitalTrend'
import { WaveformStrip } from './WaveformStrip'
import { byCode, display, NORMAL, tileState, type TileState } from './vitals'

/** Six primary tiles (SPEC A). ETCO2 has no measure code yet: always NO DATA. */
const PARAMS: { key: string; label: string; unit: string; color: string; codes: string[] }[] = [
  { key: 'hr', label: 'HR', unit: 'bpm', color: '#EF4444', codes: ['HR'] },
  { key: 'spo2', label: 'SPO2', unit: '%', color: '#06B6D4', codes: ['SPO2'] },
  { key: 'nibp', label: 'NIBP', unit: 'mmHg', color: '#EAB308', codes: ['BP_SYS', 'BP_DIA'] },
  { key: 'rr', label: 'RR', unit: 'rpm', color: '#10B981', codes: ['RR'] },
  { key: 't1', label: 'T1', unit: '°C', color: '#F97316', codes: ['TEMP'] },
  { key: 'etco2', label: 'ETCO2', unit: 'mmHg', color: '#22C55E', codes: ['ETCO2'] },
]

const STATE_UI: Record<TileState, { chip: string; chipCls: string; dot: string }> = {
  LIVE: { chip: 'LIVE', chipCls: 'bg-green-bg text-green-text', dot: 'bg-ok-dot' },
  ALARM: { chip: 'ALARM', chipCls: 'bg-red-bg text-red-text', dot: 'bg-p1' },
  NO_DATA: { chip: 'NO DATA', chipCls: 'bg-slate-bg text-label', dot: 'bg-p4' },
  STALE: { chip: 'DATA LAMA', chipCls: 'bg-amber-bg text-amber-text', dot: 'bg-p3-edge' },
  MANUAL: { chip: 'MANUAL', chipCls: 'bg-violet-bg text-violet-text', dot: 'bg-violet-text' },
}

const normal = (codes: string[]) => (NORMAL[codes[0]] ? `Normal ${codes.map((c) => NORMAL[c]?.join('–')).join('/')}` : '')

function useClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

/**
 * Live Patient Monitor (SPEC A) for Alarm Center and Doctor: the confirmed monitor's latest values as
 * state tiles. Only the linked monitor is shown (no preview outside Site Medic, AS-04); the API
 * refuses Admin and Viewer. Waveform = real Pleth/RESP/ABP packets, uncalibrated (WaveformStrip). Not built: secondary tiles, ECG leads, monitor alarms.
 * `trend` false hides the 15-minute trend charts and keeps tiles and waveform (Alarm Center).
 */
export function LivePatientMonitor({ caseId, trend = true }: { caseId: string; trend?: boolean }) {
  const id = useId()
  const q = useMonitorFeed(caseId)
  const now = useClock()
  const feed = q.data
  const linked = feed?.monitors.find((m) => m.linked)
  if (feed && !linked && feed.state !== 'STALE') return null
  const values = byCode(linked?.values ?? [])
  const states = PARAMS.map((p) => tileState(p.codes, values, now))
  const live = feed?.state === 'LINKED'
  const accent = states.includes('ALARM') ? 'border-l-p1' : live ? 'border-l-ok-dot' : 'border-l-p4-edge'
  const lastAt = linked?.values.reduce((a, v) => (v.measured_at > a ? v.measured_at : a), '')
  return (
    <section className={`flex flex-col gap-3 rounded-[14px] border border-l-4 border-card-line bg-white p-4 ${accent}`} aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${id}-title`} className="font-semibold">
          Live Patient Monitor
        </h3>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-bold ${live ? 'border-green-text/30 bg-green-bg text-green-text' : 'border-p4-edge bg-slate-bg text-label'}`}>
          <span aria-hidden="true" className={`size-2 rounded-full ${live ? 'bg-ok-dot' : 'bg-p4-edge'}`} />
          {live ? 'LIVE' : 'OFFLINE'}
        </span>
        <span className="flex-1" />
        <button type="button" aria-label="Muat ulang feed" onClick={() => void q.refetch()} className="inline-flex size-9 items-center justify-center rounded-lg border border-input-line bg-white hover:border-primary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />
          </svg>
        </button>
      </div>
      <ErrorNotice error={q.error} />
      {!feed ? (
        q.isPending && <p className="text-sm text-label">Memuat…</p>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2 text-xs text-label">
            <span className="rounded-full bg-chip px-2 py-0.5 font-semibold text-primary">Contec</span>
            {linked ? (
              <>
                <span>Langsung dari monitor, belum tersimpan</span>
                <span className="flex-1" />
                <span className="font-mono">
                  {linked.device.external_id} · {lastAt ? `${formatTime(lastAt)} (${age(lastAt, now)})` : 'belum ada nilai'}
                </span>
              </>
            ) : (
              <span>Monitor yang dikonfirmasi belum mengirim data.</span>
            )}
          </p>
          {feed.state === 'STALE' && linked && (
            <p role="status" className="rounded-lg bg-amber-bg px-3 py-2 text-sm font-semibold text-amber-text">
              Data monitor terakhir {age(linked.last_received_at, now)}. Pakai vital manual bila perlu.
            </p>
          )}
          <ul aria-label={`Nilai terbaru monitor ${linked?.device.external_id ?? ''}`.trim()} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
            {PARAMS.map((p, i) => {
              const s = states[i]
              const ui = STATE_UI[s]
              const val = display(p.codes, values)
              return (
                <li
                  key={p.key}
                  style={{ borderTopColor: p.color }}
                  className={`flex min-w-0 flex-col gap-1 rounded-[14px] border border-t-[3px] p-3 ${s === 'ALARM' ? 'border-red-text/40 bg-red-bg/40' : 'border-card-line bg-white'}`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="label-caps flex-1">{p.label}</span>
                    <span aria-hidden="true" className={`size-2 rounded-full ${ui.dot}`} />
                  </span>
                  <span className="flex items-baseline gap-1">
                    <span className={`font-mono text-[30px] leading-tight font-bold tabular-nums ${s === 'NO_DATA' ? 'text-p4-edge' : s === 'ALARM' ? 'text-red-text' : s === 'STALE' ? 'text-label' : 'text-text'}`}>
                      {val ?? '—'}
                    </span>
                    <span className="text-xs text-label">{p.unit}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] text-label">
                    <span className="flex-1">{normal(p.codes)}</span>
                    <span className={`rounded px-1.5 font-bold ${ui.chipCls}`}>{ui.chip}</span>
                  </span>
                </li>
              )
            })}
          </ul>
          {linked && trend && <VitalTrend caseId={caseId} values={linked.values} now={now} />}
          {linked && <WaveformStrip caseId={caseId} />}
        </>
      )}
    </section>
  )
}
