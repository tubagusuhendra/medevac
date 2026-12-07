import { useEffect, useRef, useSyncExternalStore } from 'react'
import { answerConfirm, getConfirm, subscribeConfirm } from '../lib/confirm'

const btn = 'h-10 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'

/**
 * Modal for `confirm()` (lib/confirm). Native <dialog> + showModal(): focus trap, Esc = Batal, inert page
 * behind it, focus returns to the opener on close (WAI-ARIA APG alertdialog). Focus starts on Batal so an
 * accidental Enter never runs a destructive action. Mount once in App, next to <Toaster />.
 */
export function ConfirmDialog() {
  const req = useSyncExternalStore(subscribeConfirm, getConfirm, () => null)
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (req && !d.open) {
      d.showModal()
      cancelRef.current?.focus()
    } else if (!req && d.open) d.close()
  }, [req])

  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby={req?.message ? 'confirm-msg' : undefined}
      // Esc fires `cancel`; answer here so the promise settles exactly once.
      onCancel={(e) => (e.preventDefault(), answerConfirm(false))}
      // Click on the backdrop (the dialog element itself, outside its padding box content) = Batal.
      onClick={(e) => e.target === ref.current && answerConfirm(false)}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-[14px] border border-card-line bg-white p-0 text-text shadow-xl backdrop:bg-ink/50"
    >
      {req && (
        <div className="flex flex-col gap-4 p-5">
          <div className="flex items-start gap-3">
            {req.danger && (
              <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-red-bg font-bold text-red-text">
                !
              </span>
            )}
            <div className="min-w-0">
              <h2 id="confirm-title" className="font-semibold">
                {req.title}
              </h2>
              {req.message && (
                <p id="confirm-msg" className="mt-1 text-sm text-label">
                  {req.message}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button ref={cancelRef} type="button" onClick={() => answerConfirm(false)} className={`${btn} border border-input-line bg-white hover:border-primary`}>
              Batal
            </button>
            <button
              type="button"
              onClick={() => answerConfirm(true)}
              className={`${btn} text-white ${req.danger ? 'bg-red-text hover:bg-red-text/90' : 'bg-primary hover:bg-primary-hover'}`}
            >
              {req.confirmLabel ?? 'Ya'}
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}
