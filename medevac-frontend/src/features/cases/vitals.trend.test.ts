import { expect, it } from 'vitest'
import { addReadings, type TrendBuffer } from './vitals'

const r = (c: string, v: string, t: string) => ({ measure_code: c, value: v, measured_at: t })

it('adds only newer points, skips non-numbers, prunes old ones', () => {
  const buf: TrendBuffer = {}
  const now = Date.parse('2026-12-13T10:00:00Z')
  addReadings(buf, [r('HR', '80', '2026-12-13T09:59:00Z'), r('HR', 'x', '2026-12-13T09:59:30Z')], now, 600_000)
  addReadings(buf, [r('HR', '80', '2026-12-13T09:59:00Z'), r('HR', '82', '2026-12-13T09:59:10Z')], now, 600_000) // refetch + new
  expect(buf.HR.map((p) => p.v)).toEqual([80, 82])
  addReadings(buf, [], now + 700_000, 600_000)
  expect(buf.HR).toEqual([])
})
