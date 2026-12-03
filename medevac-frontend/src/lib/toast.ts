import { uuid } from './uuid'

export type Toast = { id: string; message: string }

let toasts: Toast[] = []
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** Brief, non-blocking confirmation (e.g. "Lapor Cepat sudah menjadi kasus MDS-..."). */
export function pushToast(message: string, ms = 6000): void {
  const id = uuid()
  toasts = [...toasts, { id, message }]
  emit()
  setTimeout(() => dismissToast(id), ms)
}

export function dismissToast(id: string): void {
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

export function subscribeToasts(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function getToasts(): Toast[] {
  return toasts
}
