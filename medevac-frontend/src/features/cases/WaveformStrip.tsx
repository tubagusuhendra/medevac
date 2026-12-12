import { useEffect, useRef } from 'react'
import { RANGE, sample, WAVES } from './waveform'

const WINDOW_S = 3 // seconds across one card, like the prototype's sweep
const FADE = 28 // px of dimming behind the sweep cursor
const BG = '#07131a'

/**
 * Bedside-style waveform grid, SIMULATED (no waveform feed from Contec yet): one dark card per channel,
 * glowing trace, sweep cursor. Stateless: each pixel is a pure function of time, so no sample buffers;
 * swap `sample` for real buffers when the feed exists. One animation loop draws all cards.
 * Static frame when the user prefers reduced motion.
 */
export function WaveformStrip({ hr }: { hr: number | null }) {
  const cvs = useRef<(HTMLCanvasElement | null)[]>([])
  const rate = hr && hr > 20 ? hr : 75
  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    const draw = (ms: number) => {
      const now = ms / 1000
      WAVES.forEach((wv, i) => {
        const cv = cvs.current[i]
        const ctx = cv?.getContext('2d')
        if (!cv || !ctx) return
        const dpr = window.devicePixelRatio || 1
        const w = cv.clientWidth
        const h = cv.clientHeight
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
          cv.width = Math.round(w * dpr)
          cv.height = Math.round(h * dpr)
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.fillStyle = BG
        ctx.fillRect(0, 0, w, h)
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.08)'
        ctx.lineWidth = 1
        ctx.beginPath()
        for (let g = 1; g < 4; g++) { ctx.moveTo(0, (h * g) / 4); ctx.lineTo(w, (h * g) / 4) }
        for (let g = 1; g < 8; g++) { ctx.moveTo((w * g) / 8, 0); ctx.lineTo((w * g) / 8, h) }
        ctx.stroke()
        const speed = w / WINDOW_S // px per second
        const head = still ? w : (now * speed) % w
        const [lo, hi] = RANGE[wv.shape]
        const top = 22 // room for the label
        ctx.strokeStyle = wv.color
        ctx.lineWidth = 1.6
        ctx.shadowColor = wv.color
        ctx.shadowBlur = 6
        ctx.beginPath()
        for (let x = 0; x < w; x++) {
          const t = now - ((head - x + w) % w) / speed // right of the head = previous sweep
          const y = h - 6 - ((sample(wv.shape, t, rate) - lo) / (hi - lo)) * (h - top - 6)
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
        }
        ctx.stroke()
        ctx.shadowBlur = 0
        if (!still) {
          const f = ctx.createLinearGradient(head - FADE, 0, head + 8, 0)
          f.addColorStop(0, 'rgba(7, 19, 26, 0)')
          f.addColorStop(0.55, 'rgba(7, 19, 26, 0.55)')
          f.addColorStop(1, 'rgba(7, 19, 26, 0.92)')
          ctx.fillStyle = f
          ctx.fillRect(head - FADE, 0, FADE + 8, h)
          ctx.strokeStyle = 'rgba(255,255,255,0.35)'
          ctx.lineWidth = 1
          ctx.beginPath(); ctx.moveTo(head, 0); ctx.lineTo(head, h); ctx.stroke()
        }
      })
      if (!still) raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [rate])
  return (
    <figure className="m-0 flex flex-col gap-2 rounded-[14px] bg-[#041015] p-3">
      <figcaption className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
        <span className="font-semibold text-white">Waveforms</span>
        <span className="rounded-full bg-amber-bg px-2 py-0.5 font-bold text-amber-text">SIMULASI</span>
        <span className="flex-1">Bentuk gelombang contoh, bukan data pasien. Menunggu feed waveform Contec.</span>
        <span className="font-mono text-slate-400">{WAVES.length} CH</span>
      </figcaption>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2" role="img" aria-label="Waveform simulasi, bukan data pasien">
        {WAVES.map((wv, i) => (
          <div key={wv.label} className="relative h-[110px] overflow-hidden rounded-xl border border-[#1d3a44]">
            <span className="absolute top-1.5 left-2.5 z-10 font-mono text-[10px] font-semibold tracking-[0.12em] uppercase" style={{ color: wv.color }}>
              {wv.label} · {wv.scale}
            </span>
            <canvas ref={(el) => { cvs.current[i] = el }} className="block h-full w-full" />
          </div>
        ))}
      </div>
    </figure>
  )
}
