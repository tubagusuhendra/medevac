/** Pure rules of the Live Patient Monitor and the vital chart (docs/design/live-patient-monitor/SPEC.md). */

export type TileState = 'LIVE' | 'ALARM' | 'NO_DATA' | 'STALE' | 'MANUAL'
export type Reading = { value: string; measured_at: string; manual?: boolean }

export const STALE_MS = 60_000 // SPEC: "DATA LAMA" after 60 s

// ponytail: fixed adult ranges from the design until Admin › Vital parameter thresholds exists; then read them from the API.
export const NORMAL: Record<string, [number, number]> = {
  HR: [50, 120],
  SPO2: [94, 100],
  BP_SYS: [90, 140],
  BP_DIA: [60, 90],
  RR: [10, 24],
  TEMP: [36, 37.5],
  ETCO2: [35, 45],
}

export const outOfRange = (code: string, value: string | number): boolean => {
  const r = NORMAL[code]
  const v = Number(value)
  return r != null && Number.isFinite(v) && (v < r[0] || v > r[1])
}

/** State of one tile; `codes` = its measures (NIBP = BP_SYS + BP_DIA), `values` = latest per measure. */
export function tileState(codes: string[], values: Record<string, Reading | undefined>, now: number): TileState {
  const first = values[codes[0]]
  if (!first) return 'NO_DATA'
  if (first.manual) return 'MANUAL'
  if (now - Date.parse(first.measured_at) > STALE_MS) return 'STALE'
  return codes.some((c) => values[c] && outOfRange(c, values[c]!.value)) ? 'ALARM' : 'LIVE'
}

/** Splits a time-ordered series where two points are more than `maxGapMs` apart; lines never bridge a gap. */
export function segments<T>(points: T[], time: (p: T) => number, maxGapMs: number): T[][] {
  const out: T[][] = []
  points.forEach((p, i) => {
    if (i === 0 || time(p) - time(points[i - 1]) > maxGapMs) out.push([p])
    else out[out.length - 1].push(p)
  })
  return out
}

export type Summary = { source: 'LIVE' | 'RECORDED' | 'NONE'; reading: Reading | null }

/** Summary tile source: the live monitor value, else the last recorded one, else nothing (never "—" while live sends). */
export function summarySource(live: Reading | undefined, recorded: Reading | undefined): Summary {
  if (live) return { source: 'LIVE', reading: live }
  if (recorded) return { source: 'RECORDED', reading: recorded }
  return { source: 'NONE', reading: null }
}

export const byCode = (values: (Reading & { measure_code: string })[]): Record<string, Reading | undefined> => Object.fromEntries(values.map((v) => [v.measure_code, v]))

/** "118/76" for NIBP, the single value otherwise; null when the first measure is missing. */
export const display = (codes: string[], v: Record<string, Reading | undefined>): string | null =>
  v[codes[0]] ? codes.map((c) => v[c]?.value ?? '—').join('/') : null

export type TrendPoint = { t: number; v: number }
export type TrendBuffer = Record<string, TrendPoint[]>

/** Appends readings newer than the last stored point of their measure (idempotent: a refetch of the same
 * feed adds nothing) and drops points older than `keepMs` before `now`. Mutates and returns `buf`. */
export function addReadings(buf: TrendBuffer, values: { measure_code: string; value: string; measured_at: string }[], now: number, keepMs: number): TrendBuffer {
  for (const r of values) {
    const t = Date.parse(r.measured_at)
    const v = Number(r.value)
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue
    const a = (buf[r.measure_code] ??= [])
    if (!a.length || t > a[a.length - 1].t) a.push({ t, v })
  }
  for (const k of Object.keys(buf)) buf[k] = buf[k].filter((p) => p.t >= now - keepMs)
  return buf
}
