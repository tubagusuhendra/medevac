import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)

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
