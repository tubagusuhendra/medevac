import { expect, it } from 'vitest'
import { sample, WAVES } from './waveform'

it('is periodic and finite for every channel', () => {
  for (const w of WAVES) {
    const a = sample(w.shape, 1.3, 60)
    expect(Number.isFinite(a)).toBe(true)
    expect(sample(w.shape, 1.3 + (w.shape === 'resp' ? 60 / 16 : 1), 60)).toBeCloseTo(a, 6) // period: 1 s at 60/min, 3.75 s for resp
  }
})
it('ecg R peak is the max of a beat', () => {
  const xs = Array.from({ length: 100 }, (_, i) => sample('ecg', i / 100, 60))
  expect(Math.max(...xs)).toBeGreaterThan(0.9)
})
