import { useSyncExternalStore } from 'react'
import { dismissToast, getToasts, subscribeToasts } from '../lib/toast'

/** Stacked, dismissible confirmations (e.g. a Lapor Cepat becoming a case). Mount once in App. */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, () => [])
  if (toasts.length === 0) return null
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-12 z-50 flex flex-col items-center gap-2 p-4 max-sm:bottom-16 sm:items-end [&>*]:pointer-events-auto">
      {toasts.map((t) => (
        <div key={t.id} className="flex max-w-sm items-start gap-3 rounded-lg border border-line-soft bg-ink px-4 py-3 text-sm text-white shadow-lg">
          <p className="flex-1">{t.message}</p>
          <button type="button" onClick={() => dismissToast(t.id)} aria-label="Tutup" className="shrink-0 text-on-ink-muted hover:text-white">
            ✕
          </button>
        </div>
      ))}
    </div>
  )
}
