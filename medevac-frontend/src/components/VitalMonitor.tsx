/** Contec-style patient monitor (sample case-medic-flow) drawn from the case vital snapshot.
 * ponytail: every waveform is SIMULATED from snapshot HR/RR (no Contec HL7 feed yet), params the
 * snapshot lacks show NO DATA. Swap `wave()` for device samples when MON-02 ingest lands. */
type Vital = { hr?: string | null; bp?: string | null; spo2?: string | null; rr?: string | null; temp?: string | null }
type Status = 'normal' | 'abnormal' | 'critical' | 'no_data'
type Kind = 'ECG' | 'PLETH' | 'ABP' | 'RESP'

const num = (v?: string | null) => (v == null || v.trim() === '' ? NaN : parseFloat(v))
// Display flag only (reference range), never a medical decision (CLAUDE.md).
function flag(x: number, [lo, hi]: [number, number], [clo, chi]: [number, number]): Status {
  if (Number.isNaN(x)) return 'no_data'
  if (x < clo || x > chi) return 'critical'
  return x < lo || x > hi ? 'abnormal' : 'normal'
}
const fmt = (x: number) => (Number.isNaN(x) ? '' : String(x))

const TONE: Record<Status, string> = {
  normal: 'bg-green-bg text-green-text',
  abnormal: 'bg-amber-bg text-amber-text',
  critical: 'bg-red-bg text-red-text',
  no_data: 'bg-slate-bg text-slate-text',
}

const N = 240 // samples per drawn window
const WINDOW_S = 4 // seconds visible per lane

/** `cycles` whole beats/breaths in 0..1, so two copies tile without a seam. */
export function wave(kind: Kind, cycles: number): number[] {
  return Array.from({ length: N }, (_, i) => {
    const t = ((i / N) * cycles) % 1
    const g = (c: number, w: number, a: number) => a * Math.exp(-((t - c) ** 2) / w)
    if (kind === 'RESP') return 0.5 - 0.4 * Math.cos(2 * Math.PI * t)
    if (kind === 'PLETH') return 0.15 + g(0.25, 0.008, 0.75) + g(0.5, 0.006, 0.25)
    if (kind === 'ABP') return 0.1 + g(0.2, 0.004, 0.75) + g(0.38, 0.01, 0.45) + g(0.55, 0.004, 0.12)
    return 0.35 + g(0.15, 0.0006, 0.08) - g(0.27, 0.00008, 0.08) + g(0.3, 0.0001, 0.6) - g(0.33, 0.00008, 0.15) + g(0.55, 0.002, 0.14)
  })
}

function Wave({ label, color, kind, rate }: { label: string; color: string; kind: Kind; rate: number }) {
  const cycles = Math.max(1, Math.round((WINDOW_S * rate) / 60))
  const pts = wave(kind, cycles)
  // Two copies side by side, scrolled left by one copy: a seamless running trace (CSS, no JS loop).
  const d = [...pts, ...pts].map((y, i) => `${((i / N) * 300).toFixed(1)},${(56 - y * 52).toFixed(1)}`).join(' ')
  return (
    <figure className="relative h-20 overflow-hidden rounded-xl bg-[#07131a]">
      <figcaption className="absolute left-2.5 top-1.5 z-10 text-[10px] font-semibold tracking-[0.12em]" style={{ color }}>
        {label}
      </figcaption>
      <svg
        viewBox="0 0 600 60"
        preserveAspectRatio="none"
        className="h-full w-[200%]"
        style={{ animation: `wave-scroll ${((cycles * 60) / rate).toFixed(2)}s linear infinite` }}
        role="img"
        aria-label={`Grafik ${label}`}
      >
        <polyline points={d} fill="none" stroke={color} strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
      </svg>
    </figure>
  )
}

const ECG = '#2dd4bf'
const CH = '#fbbf24'
const LANES: [string, Kind, string][] = [
  ['ECG1', 'ECG', ECG], ['ECG2', 'ECG', ECG], ['ECG3', 'ECG', ECG], ['PLETH', 'PLETH', '#38bdf8'], ['RESP', 'RESP', CH],
  ['CH9', 'ECG', CH], ['CH10', 'ECG', CH], ['CH11', 'ECG', CH], ['CH12', 'ECG', CH], ['CH13', 'ECG', CH],
  ['CH16', 'ABP', CH], ['CH17', 'ABP', CH], ['CH19', 'ABP', CH], ['CH20', 'ABP', CH],
] // prettier-ignore

export function VitalMonitor({ vital: v, ekg = [] }: { vital: Vital; ekg?: (string | null)[] }) {
  const hr = num(v.hr)
  const rr = num(v.rr)
  const [sys, dia] = (v.bp ?? '').split('/').map((x) => num(x))
  const mean = Number.isNaN(sys) || Number.isNaN(dia) ? NaN : Math.round(dia + (sys - dia) / 3)
  const t = num(v.temp)
  const tiles: [string, number, string, Status, string][] = [
    ['HR', hr, 'bpm', flag(hr, [60, 100], [40, 140]), '#ef4444'],
    ['SpO2', num(v.spo2), '%', flag(num(v.spo2), [95, 100], [90, 100]), '#06b6d4'],
    ['PR', hr, 'bpm', flag(hr, [60, 100], [40, 140]), '#a78bfa'],
    ['RR', rr, 'rpm', flag(rr, [12, 20], [8, 30]), '#10b981'],
    ['NIBP Sys', sys, 'mmHg', flag(sys, [90, 140], [80, 180]), '#eab308'],
    ['NIBP Mean', mean, 'mmHg', flag(mean, [70, 105], [60, 120]), '#eab308'],
    ['NIBP Dia', dia, 'mmHg', flag(dia, [60, 90], [40, 110]), '#eab308'],
    ['T1', t, '°C', flag(t, [36, 37.5], [35, 39.5]), '#f97316'],
    ...(['T2', 'TD'] as const).map((k): [string, number, string, Status, string] => [k, NaN, '°C', 'no_data', '#f97316']),
    ...(['ST-1', 'ST-2', 'ST-3'] as const).map((k): [string, number, string, Status, string] => [k, NaN, 'mV', 'no_data', '#60a5fa']),
    ['PVC', NaN, '/min', 'no_data', '#f472b6'],
    ...(['ABP1 Sys', 'ABP1 Mean', 'ABP1 Dia', 'ABP2 Sys', 'ABP2 Mean', 'ABP2 Dia', 'EtCO2'] as const).map(
      (k): [string, number, string, Status, string] => [k, NaN, 'mmHg', 'no_data', '#34d399'],
    ),
  ]
  return (
    <section className="rounded-[14px] border border-card-line bg-white p-4" aria-labelledby="vm-title">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 id="vm-title" className="font-semibold">
          Live Patient Monitor
        </h3>
        <span className="rounded border border-todo-line bg-todo-bg px-1.5 py-0.5 text-[10px] font-bold uppercase text-todo-text">Simulasi</span>
        <span className="text-xs text-label">Grafik dibentuk dari snapshot vital kasus, bukan feed device.</span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
        {tiles.map(([k, x, unit, st, color]) => (
          <div key={k} className="relative overflow-hidden rounded-xl border border-card-line p-3">
            <div className="absolute inset-x-0 top-0 h-1" style={{ background: color }} />
            <p className="label-caps">{k}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums" style={{ color }}>
              {fmt(x) || '—'}
            </p>
            <div className="mt-1 flex items-center justify-between text-[10px]">
              <span className="text-label">{unit}</span>
              <span className={`rounded px-1.5 py-0.5 font-semibold uppercase ${TONE[st]}`}>{st.replace('_', ' ')}</span>
            </div>
          </div>
        ))}
      </div>
      {Number.isNaN(hr) ? (
        <p className="mt-3 text-xs text-label">Belum ada HR di snapshot vital, grafik tidak ditampilkan.</p>
      ) : (
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
          {LANES.filter(([, kind]) => kind !== 'RESP' || !Number.isNaN(rr)).map(([label, kind, color]) => (
            <Wave key={label} label={label} kind={kind} color={color} rate={kind === 'RESP' ? rr : hr} />
          ))}
        </div>
      )}
      <p className="mt-2 text-xs text-label">EKG: {ekg.map((e, i) => `Ch${i + 1}: ${e || '—'}`).join(' · ') || '—'}</p>
    </section>
  )
}
