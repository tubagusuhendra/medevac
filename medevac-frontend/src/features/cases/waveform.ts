/** Synthetic waveform shapes (from docs/design/live-patient-monitor prototype). No real Contec data yet:
 * the HL7 stream carries numbers only. Replace `sample` with real buffers once the binary feed is decoded. */
const g = (x: number, m: number, s: number) => Math.exp(-((x - m) * (x - m)) / (2 * s * s))

export type Shape = 'ecg' | 'ecg2' | 'ecgInv' | 'pleth' | 'abp' | 'resp'

const SHAPE: Record<Shape, (p: number) => number> = {
  ecg: (p) => 0.12 * g(p, 0.15, 0.03) - 0.12 * g(p, 0.29, 0.008) + g(p, 0.31, 0.01) - 0.25 * g(p, 0.335, 0.01) + 0.25 * g(p, 0.6, 0.05),
  ecg2: (p) => 0.08 * g(p, 0.15, 0.03) + 0.7 * g(p, 0.31, 0.012) - 0.15 * g(p, 0.34, 0.01) + 0.18 * g(p, 0.62, 0.06),
  ecgInv: (p) => 0.1 * g(p, 0.15, 0.03) + 0.35 * g(p, 0.29, 0.01) - 0.9 * g(p, 0.32, 0.015) + 0.22 * g(p, 0.6, 0.06),
  pleth: (p) => 0.9 * g(p, 0.25, 0.08) + 0.35 * g(p, 0.5, 0.07),
  abp: (p) => (p < 0.12 ? p / 0.12 : Math.exp(-(p - 0.12) * 3.2)) * 0.95 + 0.12 * g(p, 0.35, 0.03),
  resp: (p) => 0.5 + 0.5 * Math.sin(p * Math.PI * 2),
}

/** Channel list as in the prototype. `scale` is label only. */
export const WAVES: { label: string; color: string; shape: Shape; scale: string }[] = [
  { label: 'ECG1', color: '#2DD4BF', shape: 'ecg', scale: '1 mV' },
  { label: 'ECG2', color: '#2DD4BF', shape: 'ecg', scale: '1 mV' },
  { label: 'ECG3', color: '#2DD4BF', shape: 'ecg2', scale: '1 mV' },
  { label: 'PLETH', color: '#38BDF8', shape: 'pleth', scale: 'auto' },
  { label: 'RESP', color: '#F5B417', shape: 'resp', scale: 'x1' },
  { label: 'CH9', color: '#F5B417', shape: 'ecgInv', scale: '1 mV' },
  { label: 'CH10', color: '#F5B417', shape: 'ecg', scale: '1 mV' },
  { label: 'CH11', color: '#F5B417', shape: 'ecg', scale: '1 mV' },
  { label: 'CH12', color: '#F5B417', shape: 'ecg', scale: '1 mV' },
  { label: 'CH13', color: '#F5B417', shape: 'ecg2', scale: '1 mV' },
  { label: 'CH16', color: '#F5B417', shape: 'abp', scale: '0–200' },
  { label: 'CH17', color: '#F5B417', shape: 'abp', scale: '0–200' },
  { label: 'CH19', color: '#F5B417', shape: 'abp', scale: '0–200' },
  { label: 'CH20', color: '#F5B417', shape: 'abp', scale: '0–200' },
]

/** Value 0..1-ish at time `tSec` for beat/breath rate `perMin`. RESP is slower than heart. */
export function sample(shape: Shape, tSec: number, perMin: number): number {
  const rate = shape === 'resp' ? 16 : perMin
  const ph = (tSec * rate) / 60
  return SHAPE[shape](ph - Math.floor(ph))
}

/** [min, max] of one beat of a shape, so each channel fills its card like the prototype. */
export const RANGE: Record<Shape, [number, number]> = Object.fromEntries(
  (Object.keys(SHAPE) as Shape[]).map((k) => {
    const xs = Array.from({ length: 200 }, (_, i) => SHAPE[k](i / 200))
    return [k, [Math.min(...xs), Math.max(...xs)]]
  }),
) as Record<Shape, [number, number]>
