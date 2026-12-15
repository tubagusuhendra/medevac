import { addReadings, segments, type TrendBuffer } from './vitals'

const WIN_MS = 15 * 60_000
const GAP_MS = 30_000 // monitor sends about every second; a longer silence is a gap, never bridged
const W = 300
const H = 64
const PANELS: { label: string; unit: string; color: string; codes: string[]; scale: [number, number] }[] = [
  { label: 'HR', unit: 'bpm', color: '#EF4444', codes: ['HR'], scale: [40, 160] },
  { label: 'SPO2', unit: '%', color: '#06B6D4', codes: ['SPO2'], scale: [84, 100] },
  { label: 'NIBP', unit: 'mmHg', color: '#EAB308', codes: ['BP_SYS', 'BP_DIA'], scale: [40, 180] },
  { label: 'RR', unit: 'rpm', color: '#10B981', codes: ['RR'], scale: [0, 40] },
  { label: 'T1', unit: '°C', color: '#F97316', codes: ['TEMP'], scale: [35, 40] },
]
// ponytail: in-memory per case, empty after a page reload; add GET /cases/{id}/monitor-trend to prefill.
const buffers = new Map<string, TrendBuffer>()

/** Rolling 15 min trend of the live monitor values (real data, built from the feed as it arrives). */
export function VitalTrend({ caseId, values, now }: { caseId: string; values: { measure_code: string; value: string; measured_at: string }[]; now: number }) {
  let buf = buffers.get(caseId)
  if (!buf) buffers.set(caseId, (buf = {}))
  addReadings(buf, values, now, WIN_MS) // idempotent: same feed twice adds nothing
  const from = now - WIN_MS
  return (
    <section aria-label="Tren vital 15 menit terakhir" className="flex flex-col gap-2 rounded-[14px] bg-[#041015] p-3">
      <h4 className="flex items-center gap-2 text-xs text-slate-300">
        <span className="font-semibold text-white">Tren vital</span>
        <span>15 menit terakhir, dari monitor</span>
      </h4>
      <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 xl:grid-cols-5">
        {PANELS.map((p) => {
          const x = (t: number) => ((t - from) / WIN_MS) * W
          const y = (v: number) => Math.max(2, Math.min(H - 2, H - ((v - p.scale[0]) / (p.scale[1] - p.scale[0])) * H))
          const last = buf[p.codes[0]]?.at(-1)
          return (
            <li key={p.label} className="relative overflow-hidden rounded-xl border border-[#1d3a44] bg-[#07131a] px-2.5 pt-1.5 pb-1">
              <div className="flex items-baseline gap-1.5 font-mono text-[10px] font-semibold tracking-[0.12em] uppercase" style={{ color: p.color }}>
                <span className="flex-1">{p.label}</span>
                <span className="text-[15px] tabular-nums">{last ? p.codes.map((c) => buf[c]?.at(-1)?.v ?? '—').join('/') : '—'}</span>
                <span className="text-slate-400 normal-case">{p.unit}</span>
              </div>
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-16 w-full" role="img" aria-label={`Tren ${p.label}${last ? '' : ', belum ada data'}`}>
                {[1, 2, 3].map((g) => (
                  <line key={g} x1="0" x2={W} y1={(H * g) / 4} y2={(H * g) / 4} stroke="rgba(45,212,191,0.08)" />
                ))}
                {p.codes.map((c, ci) =>
                  segments(buf[c] ?? [], (q) => q.t, GAP_MS).map((seg, si) =>
                    seg.length === 1 ? (
                      <circle key={`${c}${si}`} cx={x(seg[0].t)} cy={y(seg[0].v)} r="1.8" fill={p.color} opacity={ci ? 0.6 : 1} />
                    ) : (
                      <polyline key={`${c}${si}`} points={seg.map((q) => `${x(q.t).toFixed(1)},${y(q.v).toFixed(1)}`).join(' ')} fill="none" stroke={p.color} strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" opacity={ci ? 0.6 : 1} style={{ filter: `drop-shadow(0 0 3px ${p.color})` }} />
                    ),
                  ),
                )}
              </svg>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
