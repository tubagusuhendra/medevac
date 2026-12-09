import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { DataTable } from '../../components/DataTable'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useVitalPanel } from './VitalRecordingPanel'
import { formatTime } from './labels'

type Obs = components['schemas']['ObservationOut']
type Recording = components['schemas']['RecordingOut']

const card = 'rounded-[14px] border border-card-line bg-white p-4'
const POLL_MS = 15_000
const RANGES = [
  { key: '15m', label: '15 menit', ms: 15 * 60_000 },
  { key: '1h', label: '1 jam', ms: 60 * 60_000 },
  { key: '6h', label: '6 jam', ms: 6 * 60 * 60_000 },
  { key: 'case', label: 'Sejak kasus dibuka', ms: 0 },
] as const
type RangeKey = (typeof RANGES)[number]['key']
const MEASURES: { code: string; label: string }[] = [
  { code: 'HR', label: 'Nadi (x/mnt)' },
  { code: 'SPO2', label: 'SpO₂ (%)' },
  { code: 'BP_SYS', label: 'TD sistolik (mmHg)' },
  { code: 'BP_DIA', label: 'TD diastolik (mmHg)' },
  { code: 'RR', label: 'Laju napas (x/mnt)' },
  { code: 'TEMP', label: 'Suhu (°C)' },
]
const LABEL = Object.fromEntries(MEASURES.map((m) => [m.code, m.label]))
const W = 600
const H = 90

/**
 * One parameter on the shared time axis. Points further apart than 1.5 intervals are a gap: the line
 * breaks there and is never bridged (VR-09). Recording windows are a background band; manual values
 * are squares, device values are dots.
 */
function Sparkline({ points, from, to, bands, interval }: { points: Obs[]; from: number; to: number; bands: Recording[]; interval: number }) {
  const vals = points.map((p) => Number(p.value))
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  const pad = hi === lo ? 1 : (hi - lo) * 0.15
  const x = (t: number) => ((t - from) / (to - from)) * W
  const y = (v: number) => H - ((v - (lo - pad)) / (hi + pad - (lo - pad))) * H
  const segments: Obs[][] = []
  points.forEach((p, i) => {
    const prev = points[i - 1]
    if (!prev || Date.parse(p.measured_at) - Date.parse(prev.measured_at) > interval * 1500) segments.push([p])
    else segments[segments.length - 1].push(p)
  })
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-20 w-full" aria-hidden="true">
      {bands.map((b) => (
        <rect key={b.id} x={x(Date.parse(b.started_at))} width={Math.max(1, x(Date.parse(b.ended_at ?? b.planned_end_at)) - x(Date.parse(b.started_at)))} y={0} height={H} className="fill-green-bg" />
      ))}
      {segments.filter((s) => s.length > 1).map((s) => (
        <polyline key={s[0].id} points={s.map((p) => `${x(Date.parse(p.measured_at))},${y(Number(p.value))}`).join(' ')} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" className="stroke-primary" />
      ))}
      {points.map((p) =>
        p.source_type === 'MANUAL' ? (
          <rect key={p.id} x={x(Date.parse(p.measured_at)) - 3} y={y(Number(p.value)) - 3} width={6} height={6} className="fill-amber-text" />
        ) : (
          segments.some((s) => s.length === 1 && s[0].id === p.id) && <circle key={p.id} cx={x(Date.parse(p.measured_at))} cy={y(Number(p.value))} r={3} className="fill-primary" />
        ),
      )}
    </svg>
  )
}

/**
 * Grafik dan tabel vital (VR-07/11). Range from now, or since the case opened. The table below is the
 * same data and is what screen readers use (the chart is decorative for them).
 */
export function VitalChart({ caseId, openedAt, focus }: { caseId: string; openedAt: string; focus?: { from: string; to: string } | null }) {
  const [range, setRange] = useState<RangeKey>('1h')
  const panel = useVitalPanel(caseId)
  // The window is recomputed on every poll, so a chart left open keeps moving with "now".
  const q = useQuery({
    queryKey: ['cases', 'observations', caseId, focus?.from ?? range, focus?.to ?? ''],
    queryFn: async () => {
      const now = Date.now()
      const r = RANGES.find((x) => x.key === range)!
      const w = focus ? { from: Date.parse(focus.from), to: Date.parse(focus.to) } : { from: r.ms ? now - r.ms : Date.parse(openedAt), to: now + 60_000 }
      const rows = await unwrap(
        api.GET('/v1/cases/{case_id}/observations', {
          params: { path: { case_id: caseId }, query: { from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString() } },
        }),
      )
      return { rows, ...w }
    },
    refetchInterval: focus ? false : POLL_MS,
  })
  const window_ = { from: q.data?.from ?? 0, to: q.data?.to ?? 1 }
  const rows = q.data?.rows ?? []
  const bands = (panel.data?.recordings ?? []).filter((r) => Date.parse(r.ended_at ?? r.planned_end_at) > window_.from && Date.parse(r.started_at) < window_.to)
  const interval = panel.data?.config.interval_seconds ?? 60
  const recName = (id: string | null) => {
    const r = panel.data?.recordings.find((x) => x.id === id)
    return r ? `${formatTime(r.started_at)} (${r.duration_minutes} mnt)` : '—'
  }
  return (
    <section className={card} aria-labelledby="vc-title">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 id="vc-title" className="mr-auto font-semibold">
          Grafik vital
        </h3>
        {focus ? (
          <p className="text-xs text-label">
            Rentang perekaman {formatTime(focus.from)} – {formatTime(focus.to)}
          </p>
        ) : (
          <div role="group" aria-label="Rentang waktu" className="flex flex-wrap gap-1.5">
            {RANGES.map((r) => (
              <button key={r.key} type="button" aria-pressed={range === r.key} onClick={() => setRange(r.key)} className={`h-9 rounded-lg border px-3 text-xs font-semibold ${range === r.key ? 'border-primary bg-chip text-primary' : 'border-input-line bg-white'}`}>
                {r.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <ErrorNotice error={q.error ?? panel.error} />
      {q.isPending ? (
        <p className="text-sm text-label">Memuat…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-label">Belum ada data vital pada rentang ini.</p>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-xs text-label">Pita hijau = rentang perekaman · garis putus = celah data (tidak disambung) · kotak = input manual.</p>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {MEASURES.map((m) => {
              const pts = rows.filter((o) => o.measure_code === m.code)
              if (pts.length === 0) return null
              const last = pts[pts.length - 1]
              return (
                <figure key={m.code} aria-label={m.label} className="rounded-lg border border-soft-line p-2.5">
                  <figcaption className="flex items-baseline justify-between text-xs">
                    <span className="font-semibold">{m.label}</span>
                    <span className="text-label">
                      terakhir <b className="text-sm text-text">{last.value}</b> · {formatTime(last.measured_at)}
                    </span>
                  </figcaption>
                  <Sparkline points={pts} from={window_.from} to={window_.to} bands={bands} interval={interval} />
                </figure>
              )
            })}
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Tabel vital ({rows.length})</summary>
            <div className="mt-2">
              <DataTable
                caption="Tabel vital"
                rows={[...rows].reverse()}
                rowKey={(o) => o.id}
                columns={[
                  { key: 't', header: 'Waktu ukur', cell: (o) => formatTime(o.measured_at) },
                  { key: 'm', header: 'Parameter', cell: (o) => LABEL[o.measure_code] ?? o.measure_code },
                  { key: 'v', header: 'Nilai', cell: (o) => `${o.value}${o.unit ? ` ${o.unit}` : ''}` },
                  { key: 's', header: 'Sumber', cell: (o) => (o.source_type === 'DEVICE' ? 'Monitor' : 'Manual') },
                  { key: 'r', header: 'Perekaman', cell: (o) => recName(o.recording_id) },
                ]}
              />
            </div>
          </details>
        </div>
      )}
    </section>
  )
}
