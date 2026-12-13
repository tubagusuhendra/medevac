import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef } from 'react'
import { api, unwrap } from '../../api/client'
import { useVitalsStream } from './useVitalsStream'
import { buildTrace, CHANNELS, range, type Trace } from './waveform'

const BG = '#07131a'
const SECONDS = 10 // how far back the strip looks
const POLL_MS = 2_000 // while the stream is down
const LIVE_POLL_MS = 15_000 // SSE refetches on change; this only covers a missed event

/**
 * Bedside-style waveform grid from the real Contec packets (Pleth, RESP, ABP). One dark card per
 * channel that has data. The sampling rate and amplitude scale are unknown (vendor), so every
 * channel is auto-scaled and the strip says so: a shape to follow, not a measurement.
 * ECG leads are not shown until the vendor names them. A missing packet breaks the line.
 */
export function WaveformStrip({ caseId }: { caseId: string }) {
  const live = useVitalsStream(caseId)
  const q = useQuery({
    queryKey: ['cases', 'monitor-waveforms', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/monitor-waveforms', { params: { path: { case_id: caseId }, query: { seconds: SECONDS } } })),
    refetchInterval: live ? LIVE_POLL_MS : POLL_MS,
  })
  const packets = q.data?.packets
  const traces = useMemo(
    () => CHANNELS.map((c) => ({ ...c, trace: buildTrace(packets ?? [], c.code) })).filter((c) => c.trace.samples.length > 0),
    [packets],
  )
  const named = traces.filter((c) => c.confirmed)
  const candidates = traces.filter((c) => !c.confirmed)
  if (q.isPending || !q.data?.device_id) return null
  return (
    <figure className="m-0 flex flex-col gap-2 rounded-[14px] bg-[#041015] p-3">
      <figcaption className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
        <span className="font-semibold text-white">Waveforms</span>
        <span className="rounded-full bg-amber-bg px-2 py-0.5 font-bold text-amber-text">BELUM TERKALIBRASI</span>
        <span className="flex-1">Bentuk gelombang dari monitor, skala otomatis. Bukan nilai ukur (mV, mmHg).</span>
        <span className="font-mono text-slate-400">{traces.length} CH</span>
      </figcaption>
      {traces.length === 0 ? (
        <p role="status" className="px-1 py-6 text-center text-sm text-slate-400">
          Belum ada gelombang dari monitor ini.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2" role="group" aria-label="Gelombang monitor, belum terkalibrasi">
            {named.map((c) => (
              <Channel key={c.code} label={c.label} color={c.color} trace={c.trace} />
            ))}
          </div>
          {candidates.length > 0 && (
            <details>
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">
                {candidates.length} kanal lain, belum diberi nama (lead EKG menunggu konfirmasi vendor)
              </summary>
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2" role="group" aria-label="Kanal gelombang belum dikonfirmasi">
                {candidates.map((c) => (
                  <Channel key={c.code} label={`${c.label} · belum dikonfirmasi`} color={c.color} trace={c.trace} />
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </figure>
  )
}

function Channel({ label, color, trace }: { label: string; color: string; trace: Trace }) {
  const cvs = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = cvs.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const dpr = window.devicePixelRatio || 1
    const w = cv.clientWidth
    const h = cv.clientHeight
    cv.width = Math.round(w * dpr)
    cv.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = BG
    ctx.fillRect(0, 0, w, h)
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.08)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let g = 1; g < 4; g++) { ctx.moveTo(0, (h * g) / 4); ctx.lineTo(w, (h * g) / 4) }
    for (let g = 1; g < 8; g++) { ctx.moveTo((w * g) / 8, 0); ctx.lineTo((w * g) / 8, h) }
    ctx.stroke()
    const { samples, breaks } = trace
    const [lo, hi] = range(samples)
    const top = 22
    const gaps = new Set(breaks)
    ctx.strokeStyle = color
    ctx.lineWidth = 1.6
    ctx.shadowColor = color
    ctx.shadowBlur = 6
    ctx.beginPath()
    samples.forEach((v, i) => {
      const x = samples.length > 1 ? (i / (samples.length - 1)) * w : 0
      const y = h - 6 - ((v - lo) / (hi - lo)) * (h - top - 6)
      if (i === 0 || gaps.has(i)) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }, [trace, color])
  return (
    <div className="relative h-[110px] overflow-hidden rounded-xl border border-[#1d3a44]">
      <span className="absolute top-1.5 left-2.5 z-10 font-mono text-[10px] font-semibold tracking-[0.12em] uppercase" style={{ color }}>
        {label} · skala otomatis
      </span>
      <canvas ref={cvs} role="img" aria-label={`Gelombang ${label}, ${trace.samples.length} sampel, belum terkalibrasi`} className="block h-full w-full" />
    </div>
  )
}
