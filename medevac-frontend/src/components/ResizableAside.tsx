import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

const STEP = 16

const read = (key: string, fallback: number, min: number, max: number) => {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback
  } catch {
    return fallback // storage blocked (private mode): the width just is not remembered
  }
}

/**
 * Panel whose width the user can change: drag the handle on its inner edge, or focus it and use the
 * arrow keys (Home/End = min/max, double click = default). `side="left"` is a list on the left (handle
 * on its right edge, the usual Case queue); `side="right"` is a detail/form panel on the right (handle
 * on its left edge, dragging left widens it). From `breakpoint` up only; below it the panel stacks at
 * full width. The width is kept per panel in localStorage (a UI preference only, no case or personal data).
 */
export function ResizableAside({
  id,
  label,
  defaultWidth,
  min = 240,
  max = 560,
  side = 'left',
  breakpoint = 'lg',
  reserve = 0,
  as: Tag = 'aside',
  className = '',
  children,
}: {
  /** Storage key and handle label, e.g. "case-queue". */
  id: string
  /** Accessible name of the panel (the heading that titles it). */
  label: string
  defaultWidth: number
  min?: number
  max?: number
  side?: 'left' | 'right'
  /** Tailwind breakpoint where the fixed width (and the handle) starts. */
  breakpoint?: 'lg' | '1360'
  /** Space (px) the rest of the page needs next to this panel (sidebar + list); caps the width on small windows. */
  reserve?: number
  as?: 'aside' | 'div'
  className?: string
  children: ReactNode
}) {
  const MIN = min
  // The window can be narrower than `max` allows: keep `reserve` px for what sits next to the panel.
  const [viewport, setViewport] = useState(() => window.innerWidth)
  useEffect(() => {
    const on = () => setViewport(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  const MAX = Math.max(MIN, Math.min(max, viewport - reserve))
  const key = `panel-width:${id}`
  const [stored, setWidth] = useState(() => read(key, defaultWidth, MIN, max))
  const width = Math.min(stored, MAX) // a width saved on a big screen shrinks on a small one
  const drag = useRef<{ x: number; w: number } | null>(null)
  const clamp = (n: number) => Math.min(MAX, Math.max(MIN, Math.round(n)))
  const dir = side === 'right' ? -1 : 1 // dragging towards the list widens a right-hand panel
  const bp = breakpoint === 'lg' ? { w: 'lg:w-(--panel-w)', s: 'lg:shrink-0', show: 'lg:flex' } : { w: 'min-[1360px]:w-(--panel-w)', s: 'min-[1360px]:shrink-0', show: 'min-[1360px]:flex' }

  useEffect(() => {
    try {
      localStorage.setItem(key, String(width))
    } catch {
      /* not remembered */
    }
  }, [key, width])

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { x: e.clientX, w: width }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) setWidth(clamp(drag.current.w + dir * (e.clientX - drag.current.x)))
  }
  const end = useCallback(() => {
    drag.current = null
  }, [])
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next: Record<string, number> = {
      ArrowLeft: width - dir * STEP,
      ArrowRight: width + dir * STEP,
      Home: MIN,
      End: MAX,
    }
    if (e.key in next) {
      e.preventDefault()
      setWidth(clamp(next[e.key]))
    }
  }

  return (
    <Tag
      aria-label={label}
      style={{ '--panel-w': `${width}px` } as React.CSSProperties}
      className={`relative flex w-full flex-col gap-3 ${bp.w} ${bp.s} ${className}`}
    >
      {children}
      {/* Separator handle (WAI-ARIA APG "window splitter"): value = current width in px. A right-hand panel
          scrolls (overflow clips anything outside its box), so its handle sits on the inner edge. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Ubah lebar ${label}`}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={onKeyDown}
        onDoubleClick={() => setWidth(defaultWidth)}
        className={`absolute inset-y-2 ${side === 'right' ? '-left-1.5' : '-right-3.5'} hidden w-3 cursor-col-resize touch-none items-center justify-center rounded-full outline-offset-0 hover:bg-primary/15 focus-visible:bg-primary/25 focus-visible:outline-2 focus-visible:outline-primary ${bp.show}`}
      >
        <span aria-hidden="true" className="h-8 w-0.5 rounded bg-input-line" />
      </div>
    </Tag>
  )
}
