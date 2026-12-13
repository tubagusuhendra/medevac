import { describe, expect, it } from 'vitest'
import { buildTrace, CHANNELS, range, type Packet } from './waveform'

const b64 = (xs: number[]) => btoa(String.fromCharCode(...xs))
const pkt = (channel: string, at: string, xs: number[]): Packet => ({ channel, label: 'x', measured_at: at, data: b64(xs) })

describe('buildTrace', () => {
  it('decodes the real Pleth sample from the vendor doc to the same array', () => {
    const t = buildTrace([pkt('15', '2026-12-13T07:00:00Z', [86, 86, 86, 85, 84, 83, 82, 80])], '15')
    expect(t.samples).toEqual([86, 86, 86, 85, 84, 83, 82, 80])
    expect(t.breaks).toEqual([])
  })
  it('joins consecutive packets in time order and ignores other channels', () => {
    const t = buildTrace(
      [pkt('15', '2026-12-13T07:00:01Z', [3, 4]), pkt('14', '2026-12-13T07:00:00Z', [9]), pkt('15', '2026-12-13T07:00:00Z', [1, 2])],
      '15',
    )
    expect(t.samples).toEqual([1, 2, 3, 4])
    expect(t.breaks).toEqual([])
  })
  it('marks a gap when a packet is missing, so the line is not drawn across it', () => {
    const t = buildTrace([pkt('15', '2026-12-13T07:00:00Z', [1, 2]), pkt('15', '2026-12-13T07:00:09Z', [3])], '15')
    expect(t.samples).toEqual([1, 2, 3])
    expect(t.breaks).toEqual([2])
  })
  it('skips a packet that is not valid Base64', () => {
    const bad: Packet = { channel: '15', label: 'x', measured_at: '2026-12-13T07:00:00Z', data: '***' }
    expect(buildTrace([bad, pkt('15', '2026-12-13T07:00:01Z', [5])], '15').samples).toEqual([5])
  })
})

describe('range', () => {
  it('auto-scales with a margin and centres a flat line', () => {
    expect(range([])).toEqual([0, 1])
    expect(range([100, 100])).toEqual([98, 102])
    const [lo, hi] = range([0, 100])
    expect(lo).toBeLessThan(0)
    expect(hi).toBeGreaterThan(100)
  })
})

it('shows only channels with a known meaning (no ECG leads yet)', () => {
  expect(CHANNELS.map((c) => c.code)).toEqual(['15', '14', '16', '17', '19', '20'])
})
