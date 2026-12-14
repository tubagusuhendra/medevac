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

describe('gap detection (one packet per second)', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 14, 1, 0, s)).toISOString()
  const trace = (secs: number[]) => buildTrace(secs.map((s) => pkt('15', at(s), [1, 2, 3, 4])), '15')

  it('does not break when nothing is lost, including two packets that share a second', () => {
    expect(trace([0, 1, 2, 3]).breaks).toEqual([])
    expect(trace([0, 1, 1, 2]).breaks).toEqual([]) // seen on the real monitor: same whole second twice
  })
  it('breaks as soon as one packet is lost (1 s of ECG at 256 Hz is never bridged)', () => {
    expect(trace([0, 1, 3]).breaks).toEqual([8]) // second 2 missing
    expect(trace([0, 1, 4]).breaks).toEqual([8]) // two missing: used to be drawn as continuous
    expect(trace([0, 1, 12]).breaks).toEqual([8])
  })
  it('marks every gap, at the first sample after it', () => {
    expect(trace([0, 1, 3, 4, 7]).breaks).toEqual([8, 16])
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

it('names PLETH/RESP/ABP and keeps the ECG candidates unconfirmed (CHn, never an ECG lead name)', () => {
  expect(CHANNELS.filter((c) => c.confirmed).map((c) => c.code)).toEqual(['15', '14', '16', '17', '19', '20'])
  const rest = CHANNELS.filter((c) => !c.confirmed)
  expect(rest.map((c) => c.code)).toEqual(['1', '2', '7', '9', '10', '11', '12', '13'])
  expect(rest.map((c) => c.label)).toEqual(['CH1', 'CH2', 'CH7', 'CH9', 'CH10', 'CH11', 'CH12', 'CH13'])
  expect(new Set(CHANNELS.map((c) => c.code)).size).toBe(CHANNELS.length) // no code twice
})
