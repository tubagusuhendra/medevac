import { useEffect, useRef } from 'react'
import { sample, WAVES } from './waveform'

const ROW = 44
const SPEED = 90 // px per second
const GAP = 14 // erase bar ahead of sweep head

/**
 * Sweep-style waveform panel, SIMULATED (no waveform feed from Contec yet). Stateless: every pixel is a
 * pure function of time, so no sample buffers. Static frame when the user prefers reduced motion.
 */
export function WaveformStrip({ hr }: { hr: number | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const rate = hr && hr > 20 ? hr : 75
  useEffect(() => {
    const cv = ref.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    const draw = (ms: number) => {
      const dpr = window.devicePixelRatio || 1
      const w = cv.clientWidth
      const h = ROW * WAVES.length
      if (cv.width !== w * dpr || cv.height !== h * dpr) {
        cv.width = w * dpr
        cv.height = h * dpr
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#0B1220'
      ctx.fillRect(0, 0, w, h)
      const now = ms / 1000
      const head = (now * SPEED) % w
      WAVES.forEach((wv, r) => {
        const base = r * ROW + ROW - 8
        ctx.strokeStyle = wv.color
        ctx.lineWidth = 1.5
        ctx.beginPath()
        let pen = false
        for (let x = 0; x < w; x++) {
          const ahead = (x - head + w) % w
          if (!still && ahead < GAP) { pen = false; continue }
          // age of this pixel: left of head = current sweep, right of head = previous sweep
          const t = now - (((head - x + w) % w) / SPEED)
          const y = base - sample(wv.shape, t, rate) * (ROW - 16)
          if (pen) ctx.lineTo(x, y); else ctx.moveTo(x, y)
          pen = true
        }
        ctx.stroke()
        ctx.fillStyle = wv.color
        ctx.font = '600 10px ui-monospace, monospace'
        ctx.fillText(`${wv.label}  ${wv.scale}`, 6, r * ROW + 12)
      })
      if (!still) raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [rate])
  return (
    <figure className="m-0 flex flex-col gap-1.5">
      <figcaption className="flex items-center gap-2 text-xs text-label">
        <span className="font-semibold text-text">Waveform</span>
        <span className="rounded-full bg-amber-bg px-2 py-0.5 font-bold text-amber-text">SIMULASI</span>
        <span>Bentuk gelombang contoh, bukan data pasien. Menunggu feed waveform Contec.</span>
      </figcaption>
      <canvas ref={ref} role="img" aria-label="Waveform simulasi, bukan data pasien" className="w-full rounded-lg" style={{ height: ROW * WAVES.length }} />
    </figure>
  )
}
