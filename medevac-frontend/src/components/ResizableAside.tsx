import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

const MIN = 240
const MAX = 560
const STEP = 16

const read = (key: string, fallback: number) => {
  try {
    const n = Number(localStorage.getItem(key))
    return Number.isFinite(n) && n >= MIN && n <= MAX ? n : fallback
  } catch {
    return fallback // storage blocked (private mode): the width just is not remembered
  }
}

/**
 * Left list panel (Case queue, My cases, Escalated queue) whose width the user can change: drag the
 * handle on its right edge, or focus it and use the arrow keys (Home/End = min/max, double click =
 * default). From `lg` up only; on narrow screens the list stacks above the workspace at full width.
 * The chosen width is kept per panel in localStorage (a UI preference only, no case or personal data).
 */
export function ResizableAside({
  id,
  label,
  defaultWidth,
  className = '',
  children,
}: {
  /** Storage key and handle label, e.g. "case-queue". */
  id: string
  /** Accessible name of the panel (the heading that titles it). */
  label: string
  defaultWidth: number
  className?: string
  children: ReactNode
}) {
  const key = `panel-width:${id}`
  const [width, setWidth] = useState(() => read(key, defaultWidth))
  const drag = useRef<{ x: number; w: number } | null>(null)
  const clamp = (n: number) => Math.min(MAX, Math.max(MIN, Math.round(n)))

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
    if (drag.current) setWidth(clamp(drag.current.w + e.clientX - drag.current.x))
  }
  const end = useCallback(() => {
    drag.current = null
  }, [])
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next: Record<string, number> = {
      ArrowLeft: width - STEP,
      ArrowRight: width + STEP,
      Home: MIN,
      End: MAX,
    }
    if (e.key in next) {
      e.preventDefault()
      setWidth(clamp(next[e.key]))
    }
  }

  return (
    <aside
      aria-label={label}
      style={{ '--panel-w': `${width}px` } as React.CSSProperties}
      className={`relative flex w-full flex-col gap-3 lg:w-(--panel-w) lg:shrink-0 ${className}`}
    >
      {children}
      {/* Separator handle (WAI-ARIA APG "window splitter"): value = current width in px. */}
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
        className="absolute inset-y-2 -right-3.5 hidden w-3 cursor-col-resize touch-none items-center justify-center rounded-full outline-offset-0 hover:bg-primary/15 focus-visible:bg-primary/25 focus-visible:outline-2 focus-visible:outline-primary lg:flex"
      >
        <span aria-hidden="true" className="h-8 w-0.5 rounded bg-input-line" />
      </div>
    </aside>
  )
}
