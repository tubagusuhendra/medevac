import { useEffect, useRef, useState } from 'react'

export type MenuItem = { label: string; onSelect: () => void; disabled?: boolean }

/**
 * Row actions "⋯" (list + panel pattern, TECHNICAL.md "Pola layar CRUD"). A disclosure button and a
 * list; Escape or a click elsewhere closes it. `name` labels the button for screen readers.
 */
/** `label`: a text button (e.g. "Import") instead of the small "⋯" row trigger. */
export function RowMenu({ name, items, label }: { name: string; items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  if (items.length === 0) return null
  return (
    <div ref={box} className="relative inline-block text-left">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={label ? undefined : `Aksi ${name}`}
        title={label ? undefined : 'Aksi'}
        onClick={() => setOpen((o) => !o)}
        className={
          label
            ? 'h-10 shrink-0 rounded-lg border border-input-line bg-white px-4 text-sm font-semibold hover:border-primary aria-expanded:border-primary'
            : 'flex h-5 w-7 items-center justify-center rounded-md border border-line bg-gray-100 text-lg leading-none text-ink-soft shadow-sm hover:border-action hover:text-action aria-expanded:border-action aria-expanded:bg-info-bg aria-expanded:text-action'
        }
      >
        {label ? (
          <>
            {label} <span aria-hidden="true">▾</span>
          </>
        ) : (
          <span aria-hidden="true">⋯</span>
        )}
      </button>
      {open && (
        <ul role="menu" className="absolute right-0 z-20 mt-1 min-w-44 rounded-md border border-line-soft bg-white py-1 shadow-lg">
          {items.map((i) => (
            <li key={i.label} role="none">
              <button
                type="button"
                role="menuitem"
                disabled={i.disabled}
                onClick={() => {
                  setOpen(false)
                  i.onSelect()
                }}
                className="block w-full px-3 py-2 text-left text-sm hover:bg-canvas disabled:text-muted"
              >
                {i.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
