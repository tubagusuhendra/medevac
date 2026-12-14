/** Real Contec waveform (docs/contec data grafik.docx): packets of unsigned 8-bit samples per channel.
 * The sampling rate and the amplitude scale are NOT known (vendor), so the trace is relative: each
 * channel is auto-scaled and labelled "belum terkalibrasi". Never read it as mV or mmHg. */

export type Packet = { channel: string; label: string; measured_at: string; data: string }

/** Channels shown. PLETH, RESP and ABP are named by the monitor. The ECG candidates (codes 1, 2, 7, 9-13)
 * arrive with garbled names and the vendor has not said which lead is which, so they are labelled by
 * their Contec code (CH1...) and grouped as unconfirmed: never "ECG II" until confirmed (MON-10). */
export const CHANNELS: { code: string; label: string; color: string; confirmed: boolean }[] = [
  { code: '15', label: 'PLETH', color: '#38BDF8', confirmed: true },
  { code: '14', label: 'RESP', color: '#F5B417', confirmed: true },
  { code: '16', label: 'ABP1', color: '#F87171', confirmed: true },
  { code: '17', label: 'ABP2', color: '#F87171', confirmed: true },
  { code: '19', label: 'ABP3', color: '#F87171', confirmed: true },
  { code: '20', label: 'ABP4', color: '#F87171', confirmed: true },
  ...['1', '2', '7', '9', '10', '11', '12', '13'].map((code) => ({ code, label: `CH${code}`, color: '#2DD4BF', confirmed: false })),
]

/** One packet per second per channel (measured on staging: mean and median spacing 1,00 s on all 14
 * channels). The monitor stamps whole seconds and sometimes sends two packets with the same second, so
 * the spacing between two consecutive packets is 0 or 1 s when nothing is lost. */
export const PACKET_S = 1
/** A start-to-start spacing above this means at least one packet is missing: the line breaks instead of
 * joining across data that never arrived. 1,5 s tolerates timestamp rounding, not a lost packet. Before
 * this was 2,5 s measured from the END of the previous packet (3,5 s start to start), so up to two
 * lost packets (2 s of ECG) were drawn as if continuous. */
export const GAP_S = 1.5

export type Trace = { samples: number[]; breaks: number[] } // breaks = indexes where a gap starts

const bytes = (b64: string): number[] => Array.from(atob(b64), (c) => c.charCodeAt(0))

/** Samples of one channel, oldest first, with the index of every gap. Pure: easy to test. */
export function buildTrace(packets: Packet[], channel: string): Trace {
  // Stable sort: packets sharing a second keep the API order (gateway arrival), so the trace stays continuous.
  const own = packets.filter((p) => p.channel === channel).sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at))
  const samples: number[] = []
  const breaks: number[] = []
  let lastStart = -Infinity
  for (const p of own) {
    const start = Date.parse(p.measured_at) / 1000
    let data: number[]
    try {
      data = bytes(p.data)
    } catch {
      continue // not Base64: skip the packet, never draw garbage
    }
    if (samples.length && start - lastStart > GAP_S) breaks.push(samples.length)
    samples.push(...data)
    lastStart = start
  }
  return { samples, breaks }
}

/** [min, max] of the samples with a margin; flat or empty = a small band so a flat line is centred. */
export function range(samples: number[]): [number, number] {
  if (!samples.length) return [0, 1]
  const lo = Math.min(...samples)
  const hi = Math.max(...samples)
  if (hi - lo < 4) return [lo - 2, hi + 2]
  const m = (hi - lo) * 0.08
  return [lo - m, hi + m]
}
