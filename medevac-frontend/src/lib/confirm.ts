/**
 * In-app replacement for `window.confirm`: `await confirm({...})` resolves true (Ya) or false (Batal/Esc).
 * One request at a time; a new request cancels the pending one. Rendered by <ConfirmDialog /> in App.
 */
export type ConfirmRequest = {
  title: string
  message?: string
  confirmLabel?: string
  /** Red confirm button for irreversible actions (delete, detach). */
  danger?: boolean
}

type Pending = ConfirmRequest & { resolve: (ok: boolean) => void }

let pending: Pending | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export function confirm(req: ConfirmRequest): Promise<boolean> {
  pending?.resolve(false)
  return new Promise((resolve) => {
    pending = { ...req, resolve }
    emit()
  })
}

export function answerConfirm(ok: boolean): void {
  const p = pending
  pending = null
  emit()
  p?.resolve(ok)
}

export function subscribeConfirm(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function getConfirm(): Pending | null {
  return pending
}
