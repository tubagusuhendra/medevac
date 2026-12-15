import { describe, expect, it } from 'vitest'
import { segments, summarySource, tileState } from './vitals'

const now = Date.parse('2026-12-12T10:00:00Z')
const at = (secAgo: number) => new Date(now - secAgo * 1000).toISOString()

describe('tileState', () => {
  it('covers LIVE, ALARM, NO DATA, DATA LAMA and MANUAL', () => {
    expect(tileState(['HR'], { HR: { value: '80', measured_at: at(5) } }, now)).toBe('LIVE')
    expect(tileState(['HR'], { HR: { value: '130', measured_at: at(5) } }, now)).toBe('ALARM')
    expect(tileState(['HR'], {}, now)).toBe('NO_DATA')
    expect(tileState(['HR'], { HR: { value: '130', measured_at: at(61) } }, now)).toBe('STALE')
    expect(tileState(['HR'], { HR: { value: '80', measured_at: at(5), manual: true } }, now)).toBe('MANUAL')
  })

  it('NIBP alarms when either systolic or diastolic is out of range', () => {
    const v = { BP_SYS: { value: '120', measured_at: at(5) }, BP_DIA: { value: '95', measured_at: at(5) } }
    expect(tileState(['BP_SYS', 'BP_DIA'], v, now)).toBe('ALARM')
  })
})

describe('segments', () => {
  it('breaks the line at a gap and never bridges it', () => {
    const t = [0, 60, 120, 400, 460].map((s) => s * 1000)
    expect(segments(t, (x) => x, 90_000)).toEqual([[0, 60_000, 120_000], [400_000, 460_000]])
  })
})

describe('summarySource', () => {
  const live = { value: '88', measured_at: at(4) }
  const rec = { value: '84', measured_at: at(600) }
  it('live first, then recorded, then nothing', () => {
    expect(summarySource(live, rec)).toEqual({ source: 'LIVE', reading: live })
    expect(summarySource(undefined, rec)).toEqual({ source: 'RECORDED', reading: rec })
    expect(summarySource(undefined, undefined)).toEqual({ source: 'NONE', reading: null })
  })
})
