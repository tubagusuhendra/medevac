import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
  // UI preferences (panel widths) must not leak between tests; also keeps the "no tokens in web storage"
  // assertion about this one test's own writes.
  localStorage.clear()
  sessionStorage.clear()
})

/**
 * jsdom has no matchMedia. Tests run as a desktop browser by default; a test that needs a phone calls
 * `setPhone(true)` (src/test-utils.ts), which flips the answer and notifies listeners like a real resize.
 */
type Mql = { matches: boolean; media: string; addEventListener: (t: string, l: () => void) => void; removeEventListener: (t: string, l: () => void) => void }
const listeners = new Set<() => void>()
const screen = { phone: false }
Object.assign(globalThis, { __screen: screen, __screenListeners: listeners })
window.matchMedia = ((query: string): Mql => ({
  get matches() {
    return query.includes('max-width: 767px') ? screen.phone : false
  },
  media: query,
  addEventListener: (_t, l) => listeners.add(l),
  removeEventListener: (_t, l) => listeners.delete(l),
})) as unknown as typeof window.matchMedia
afterEach(() => {
  screen.phone = false
})

// jsdom has no <dialog> methods; open/close by attribute so role="dialog" queries work.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open')
  this.dispatchEvent(new Event('close'))
}
// jsdom has no object URLs for blobs.
URL.createObjectURL ??= () => 'blob:test'
URL.revokeObjectURL ??= () => undefined
