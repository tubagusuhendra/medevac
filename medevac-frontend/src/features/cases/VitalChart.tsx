import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { DataTable } from '../../components/DataTable'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useMonitorFeed, useVitalPanel } from './VitalRecordingPanel'
import { formatTime } from './labels'
import { byCode, display, NORMAL, outOfRange, segments, summarySource, type Reading } from './vitals'

type Obs = components['schemas']['ObservationOut']
type Trend = components['schemas']['TrendPointOut']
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
/** Small multiples (SPEC B): NIBP draws systolic solid and diastolic at 60 % opacity in one panel. */
const PANELS: { label: string; unit: string; color: string; codes: string[]; scale: [number, number] }[] = [
  { label: 'HR', unit: 'bpm', color: '#EF4444', codes: ['HR'], scale: [40, 160] },
  { label: 'SpO₂', unit: '%', color: '#06B6D4', codes: ['SPO2'], scale: [84, 100] },
  { label: 'NIBP', unit: 'mmHg', color: '#EAB308', codes: ['BP_SYS', 'BP_DIA'], scale: [40, 180] },
  { label: 'RR', unit: 'rpm', color: '#10B981', codes: ['RR'], scale: [0, 40] },
  { label: 'TEMP', unit: '°C', color: '#F97316', codes: ['TEMP'], scale: [35, 40] },
]
const SUMMARY: { label: string; unit: string; codes: string[] }[] = [
  { label: 'HR', unit: 'bpm', codes: ['HR'] },
  { label: 'BP', unit: 'mmHg', codes: ['BP_SYS', 'BP_DIA'] },
  { label: 'SPO2', unit: '%', codes: ['SPO2'] },
  { label: 'RR', unit: 'rpm', codes: ['RR'] },
  { label: 'TEMP', unit: '°C', codes: ['TEMP'] },
  { label: 'EKG', unit: '', codes: ['EKG'] }, // no measure code yet: always TIDAK ADA DATA
]
const MEASURE_LABEL: Record<string, string> = { HR: 'Nadi', SPO2: 'SpO₂', BP_SYS: 'TD sistolik', BP_DIA: 'TD diastolik', RR: 'Laju napas', TEMP: 'Suhu', PAIN: 'Nyeri' }
const W = 1000
const H = 72
const clock = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' })
const hhmm = (t: number) => clock.format(t) // "14.05", browser zone like formatTime

/** Buckets of a recording inside [from, to) that ended without any value: the hatched gaps (VR-09). */
function gapsOf(r: Recording, rows: Obs[], from: number, to: number, now: number): number[] {
  const step = r.interval_seconds * 1000
  const start = Date.parse(r.started_at)
  const end = Math.min(Date.parse(r.ended_at ?? r.planned_end_at), now)
  const filled = new Set(rows.filter((o) => o.recording_id === r.id && o.bucket_start).map((o) => Date.parse(o.bucket_start!)))
  const out: number[] = []
  for (let b = start; b + step <= end; b += step) if (b + step > from && b < to && !filled.has(b)) out.push(b)
  return out
}

function Panel({ p, rows, live, from, to, bands, gaps, step }: { p: (typeof PANELS)[number]; rows: Obs[]; live: Trend[]; from: number; to: number; bands: Recording[]; gaps: number[]; step: number }) {
  const x = (t: number) => ((t - from) / (to - from)) * W
  const y = (v: number) => Math.max(1, Math.min(H - 1, H - ((v - p.scale[0]) / (p.scale[1] - p.scale[0])) * H))
  const series = p.codes.map((c) => rows.filter((o) => o.measure_code === c))
  const liveLast = p.codes.map((c) => live.filter((t) => t.measure_code === c).at(-1))
  const last = series[0].at(-1)
  // Right column: the newer of the recorded value and the live trend (the live one is labelled).
  const useLive = liveLast[0] != null && (!last || Date.parse(liveLast[0].minute) > Date.parse(last.measured_at))
  const lastVal = useLive ? liveLast.map((t) => (t ? String(Math.round(Number(t.value))) : '—')).join('/') : last ? series.map((s) => s.at(-1)?.value ?? '—').join('/') : null
  const lastOut = series.some((s) => s.length > 0 && outOfRange(s.at(-1)!.measure_code, s.at(-1)!.value))
  const norm = NORMAL[p.codes[0]]
  const id = `hatch-${p.codes[0]}`
  return (
    <div className="grid grid-cols-[84px_1fr_72px] items-center gap-2.5 border-t border-soft-line py-1 sm:grid-cols-[120px_1fr_96px]">
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-1.5 text-xs font-bold">
          <span aria-hidden="true" className="h-[3px] w-2.5 rounded-sm" style={{ background: p.color }} />
          {p.label}
        </span>
        <span className="text-[11px] text-label">
          {p.unit} · normal {p.codes.map((c) => NORMAL[c]?.join('–')).join('/')}
        </span>
      </div>
      <figure aria-label={`${p.label}: ${series[0].length} titik tersimpan, ${live.filter((t) => t.measure_code === p.codes[0]).length} titik live`} className="m-0">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[72px] w-full" aria-hidden="true">
          <defs>
            <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="3" height="6" fill="#FDBA74" />
            </pattern>
          </defs>
          {bands.map((b) => {
            const x0 = Math.max(0, x(Date.parse(b.started_at)))
            const x1 = Math.min(W, x(Date.parse(b.ended_at ?? b.planned_end_at)))
            return <rect key={b.id} data-band x={x0} width={Math.max(1, x1 - x0)} y={0} height={H} fill="#F0FDF9" />
          })}
          {norm && <rect x={0} width={W} y={y(norm[1])} height={y(norm[0]) - y(norm[1])} fill="#F1F5F9" opacity={0.8} />}
          {gaps.map((g) => (
            <rect key={g} data-gap x={x(g)} width={Math.max(4, x(g + step) - x(g))} y={0} height={H} fill={`url(#${id})`} opacity={0.8} />
          ))}
          <path d={`M0 0H${W}M0 ${H / 2}H${W}M0 ${H}H${W}`} stroke="#E2E8F0" strokeWidth={1} fill="none" vectorEffect="non-scaling-stroke" />
          {/* Live trend from the monitor (not saved): dashed, under the recorded line. */}
          {p.codes.map((c, i) =>
            segments(live.filter((t) => t.measure_code === c), (t) => Date.parse(t.minute), 90_000).map((seg) =>
              seg.length === 1 ? (
                <circle key={`live${c}${seg[0].minute}`} data-live cx={x(Date.parse(seg[0].minute))} cy={y(Number(seg[0].value))} r={2} fill="none" stroke={p.color} strokeOpacity={i ? 0.5 : 0.8} vectorEffect="non-scaling-stroke" />
              ) : (
                <polyline
                  key={`live${c}${seg[0].minute}`}
                  data-live
                  points={seg.map((t) => `${x(Date.parse(t.minute))},${y(Number(t.value))}`).join(' ')}
                  fill="none"
                  stroke={p.color}
                  strokeOpacity={i ? 0.45 : 0.75}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ),
            ),
          )}
          {series.map((s, i) =>
            segments(s, (o) => Date.parse(o.measured_at), step * 1.5).map((seg) =>
              seg.length === 1 ? (
                // a lone point between gaps: a dot, never a line across the gap
                <circle key={seg[0].id} data-lone cx={x(Date.parse(seg[0].measured_at))} cy={y(Number(seg[0].value))} r={2.5} fill={p.color} fillOpacity={i ? 0.6 : 1} vectorEffect="non-scaling-stroke" />
              ) : (
                <polyline
                  key={seg[0].id}
                  points={seg.map((o) => `${x(Date.parse(o.measured_at))},${y(Number(o.value))}`).join(' ')}
                  fill="none"
                  stroke={p.color}
                  strokeOpacity={i ? 0.6 : 1}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ),
            ),
          )}
          {series.flat().map((o) =>
            o.source_type === 'MANUAL' ? (
              <rect key={o.id} x={x(Date.parse(o.measured_at)) - 3} y={y(Number(o.value)) - 3} width={6} height={6} className="fill-violet-text" />
            ) : outOfRange(o.measure_code, o.value) ? (
              <circle key={o.id} data-out cx={x(Date.parse(o.measured_at))} cy={y(Number(o.value))} r={3} fill="#DC2626" stroke="#fff" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ) : null,
          )}
        </svg>
      </figure>
      <div className="flex flex-col text-right">
        <span className={`font-mono text-lg font-bold tabular-nums ${lastVal == null ? 'text-p4-edge' : lastOut ? 'text-red-text' : 'text-text'}`}>{lastVal ?? '—'}</span>
        <span className="text-[10px] text-label">{useLive ? 'live, belum tersimpan' : `skala ${p.scale[0]}–${p.scale[1]}`}</span>
      </div>
    </div>
  )
}

/** Summary tiles (SPEC B): live value first, then the last recorded value, else TIDAK ADA DATA. */
function SummaryTiles({ caseId, rows, now }: { caseId: string; rows: Obs[]; now: number }) {
  const feed = useMonitorFeed(caseId).data
  const linked = feed?.state === 'LINKED' ? feed.monitors.find((m) => m.linked) : undefined
  const live = byCode(linked?.values ?? [])
  const recorded: Record<string, Reading | undefined> = Object.fromEntries(rows.map((o) => [o.measure_code, o])) // rows are time-ordered: last wins
  return (
    <ul aria-label="Ringkasan vital" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
      {SUMMARY.map((t) => {
        const s = summarySource(live[t.codes[0]], recorded[t.codes[0]])
        const src = s.source === 'LIVE' ? live : recorded
        const val = s.reading ? display(t.codes, src) : null
        const out = s.reading != null && t.codes.some((c) => src[c] && outOfRange(c, src[c]!.value))
        const chip =
          s.source === 'LIVE'
            ? { text: `LIVE · ${Math.max(0, Math.round((now - Date.parse(s.reading!.measured_at)) / 1000))} dtk`, cls: 'bg-green-bg text-green-text' }
            : s.source === 'RECORDED'
              ? { text: `REKAMAN · ${hhmm(Date.parse(s.reading!.measured_at))}`, cls: 'bg-teal-bg text-teal-text' }
              : { text: 'TIDAK ADA DATA', cls: 'bg-slate-bg text-label' }
        return (
          <li key={t.label} className={`flex flex-col gap-1 rounded-xl border px-3 py-2.5 ${out ? 'border-red-text/40 bg-red-bg/40' : 'border-card-line bg-white'}`}>
            <span className="label-caps">{t.label}</span>
            <span className={`font-mono text-xl font-bold tabular-nums ${val == null ? 'text-p4-edge' : out ? 'text-red-text' : 'text-text'}`}>
              {val ?? '—'} <span className="font-sans text-[11px] font-medium text-label">{t.unit}</span>
            </span>
            <span className={`self-start rounded px-1.5 text-[10px] font-bold ${chip.cls}`}>{chip.text}</span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Grafik vital, riwayat rekaman (SPEC B, VR-07/11). Small multiples on one time axis with recording
 * bands, normal bands, hatched gaps (never bridged, VR-09) and red dots outside the normal range.
 * The table below is the same data and is what screen readers use.
 * ponytail: 1-minute points at every range (6 h = 360 per measure, fine for SVG); add 5-minute
 * averaging (SPEC) when ranges get longer or the chart slows down.
 */
export function VitalChart({ caseId, openedAt, focus }: { caseId: string; openedAt: string; focus?: { from: string; to: string } | null }) {
  const [range, setRange] = useState<RangeKey>('1h')
  const panel = useVitalPanel(caseId)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  // The window is recomputed on every poll, so a chart left open keeps moving with "now".
  const q = useQuery({
    queryKey: ['cases', 'observations', caseId, focus?.from ?? range, focus?.to ?? ''],
    queryFn: async () => {
      const t = Date.now()
      const r = RANGES.find((x) => x.key === range)!
      const w = focus ? { from: Date.parse(focus.from), to: Date.parse(focus.to) } : { from: r.ms ? t - r.ms : Date.parse(openedAt), to: t }
      const rows = await unwrap(
        api.GET('/v1/cases/{case_id}/observations', {
          params: { path: { case_id: caseId }, query: { from: new Date(w.from).toISOString(), to: new Date(w.to + 60_000).toISOString() } },
        }),
      )
      return { rows, ...w }
    },
    refetchInterval: focus ? false : POLL_MS,
  })
  const from = q.data?.from ?? 0
  const to = Math.max(q.data?.to ?? 1, from + 1)
  const rows = q.data?.rows ?? []
  const step = (panel.data?.config.interval_seconds ?? 60) * 1000
  const bands = (panel.data?.recordings ?? []).filter((r) => Date.parse(r.ended_at ?? r.planned_end_at) > from && Date.parse(r.started_at) < to)
  const gaps = bands.flatMap((r) => gapsOf(r, rows, from, to, now))
  const points = new Set(rows.filter((o) => o.recording_id && o.bucket_start).map((o) => `${o.recording_id}${o.bucket_start}`)).size
  const recName = (id: string | null) => {
    const r = panel.data?.recordings.find((x) => x.id === id)
    return r ? `${formatTime(r.started_at)} (${r.duration_minutes} mnt)` : '—'
  }
  const pct = (t: number) => Math.max(0, Math.min(100, ((t - from) / (to - from)) * 100))
  const feedLive = useMonitorFeed(caseId).data?.state === 'LINKED'
  // Live trend (monitor staging values, not the record): no recording needed, so the chart moves as
  // soon as the monitor is confirmed. Not in a recording-focus view (that shows saved data only).
  const trend = useQuery({
    queryKey: ['cases', 'monitor-trend', caseId, from, to],
    enabled: !focus && q.data != null,
    queryFn: () =>
      unwrap(api.GET('/v1/cases/{case_id}/monitor-trend', { params: { path: { case_id: caseId }, query: { from: new Date(from).toISOString(), to: new Date(to + 60_000).toISOString() } } })),
  })
  const live = trend.data ?? []
  return (
    <section className={`${card} flex flex-col gap-3`} aria-labelledby="vc-title">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="vc-title" className="font-semibold">
          Grafik vital
        </h3>
        <span className="mr-auto text-xs text-label">
          {points} titik · {gaps.length} celah · {bands.length} sesi dalam rentang
        </span>
        {focus ? (
          <p className="text-xs text-label">
            Rentang perekaman {formatTime(focus.from)} – {formatTime(focus.to)}
          </p>
        ) : (
          <div role="group" aria-label="Rentang waktu" className="flex flex-wrap gap-1.5">
            {RANGES.map((r) => (
              <button key={r.key} type="button" aria-pressed={range === r.key} onClick={() => setRange(r.key)} className={`h-9 rounded-lg border px-3 text-xs font-semibold ${range === r.key ? 'border-primary bg-teal-bg text-teal-text' : 'border-input-line bg-white'}`}>
                {r.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <ErrorNotice error={q.error ?? panel.error} />
      {q.isPending ? (
        <p className="text-sm text-label">Memuat…</p>
      ) : rows.length === 0 && live.length === 0 ? (
        <div className="flex flex-col gap-1 rounded-xl border border-dashed border-input-line bg-page/60 p-5">
          <strong className="text-sm">Belum ada data rekaman pada rentang ini</strong>
          <span className="text-sm text-label">
            {feedLive
              ? 'Monitor terhubung, menunggu nilai pertama.'
              : 'Monitor tidak mengirim data. Tile di bawah kosong sampai monitor terhubung lagi.'}
          </span>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <div className="min-w-[520px]">
              <div className="grid grid-cols-[84px_1fr_72px] items-end gap-2.5 sm:grid-cols-[120px_1fr_96px]">
                <span className="text-[11px] text-label">Sesi rekam</span>
                <div className="relative h-5">
                  {bands.map((b) => {
                    const left = pct(Date.parse(b.started_at))
                    const active = b.status === 'RUNNING'
                    return (
                      <span
                        key={b.id}
                        className={`absolute top-0 h-[18px] overflow-hidden rounded px-1 text-[10px] leading-[18px] font-bold whitespace-nowrap ${active ? 'bg-[#0F766E] text-white' : 'bg-teal-bg text-teal-text'}`}
                        style={{ left: `${left}%`, width: `${Math.max(0.6, pct(Date.parse(b.ended_at ?? b.planned_end_at)) - left)}%` }}
                      >
                        {active ? '● Merekam' : `${hhmm(Date.parse(b.started_at))}–${hhmm(Date.parse(b.ended_at ?? b.planned_end_at))}`}
                      </span>
                    )
                  })}
                </div>
                <span className="text-right text-[11px] text-label">Terakhir</span>
              </div>
              {PANELS.map((p) => (
                <Panel key={p.label} p={p} rows={rows} live={live} from={from} to={to} bands={bands} gaps={gaps} step={step} />
              ))}
              <div className="grid grid-cols-[84px_1fr_72px] gap-2.5 border-t border-card-line pt-1 sm:grid-cols-[120px_1fr_96px]">
                <span />
                <div className="relative h-4 font-mono text-[11px] text-label">
                  {[0, 0.25, 0.5, 0.75, 1].map((f, i) => (
                    <span key={f} className="absolute" style={{ left: `${f * 100}%`, transform: `translateX(${i === 0 ? '0' : i === 4 ? '-100%' : '-50%'})` }}>
                      {hhmm(from + (to - from) * f)}
                    </span>
                  ))}
                </div>
                <span />
              </div>
            </div>
          </div>
          <ul aria-label="Legenda grafik" className="flex flex-wrap gap-4 text-xs text-label">
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-0 w-3.5 border-t-2 border-dashed border-text" />
              Live dari monitor (belum tersimpan)
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-0.5 w-3.5 bg-text" />
              Tersimpan (rekam / simpan vital)
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-3.5 border border-[#A7F3D0] bg-[#F0FDF9]" />
              Sesi rekam
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-3.5 bg-[#F1F5F9]" />
              Rentang normal
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-3.5 bg-[repeating-linear-gradient(45deg,#FDBA74_0_3px,#fff_3px_6px)]" />
              Celah (titik tidak masuk)
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-full bg-[#DC2626]" />
              Di luar rentang normal
            </li>
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 bg-violet-text" />
              Input manual
            </li>
          </ul>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Tabel vital ({rows.length})</summary>
            <div className="mt-2">
              <DataTable
                caption="Tabel vital"
                rows={[...rows].reverse()}
                rowKey={(o) => o.id}
                columns={[
                  { key: 't', header: 'Waktu ukur', cell: (o) => formatTime(o.measured_at) },
                  { key: 'm', header: 'Parameter', cell: (o) => MEASURE_LABEL[o.measure_code] ?? o.measure_code },
                  { key: 'v', header: 'Nilai', cell: (o) => `${o.value}${o.unit ? ` ${o.unit}` : ''}` },
                  { key: 's', header: 'Sumber', cell: (o) => (o.source_type === 'DEVICE' ? 'Monitor' : 'Manual') },
                  { key: 'r', header: 'Perekaman', cell: (o) => recName(o.recording_id) },
                ]}
              />
            </div>
          </details>
        </>
      )}
      {!focus && <SummaryTiles caseId={caseId} rows={rows} now={now} />}
    </section>
  )
}
