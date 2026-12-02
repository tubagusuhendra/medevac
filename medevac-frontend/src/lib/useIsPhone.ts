import { useSyncExternalStore } from 'react'

/**
 * True on a phone-sized screen. The layout follows the screen, not the role: a browser on a desktop
 * gets the desktop design (side menu), a phone gets the phone design (title bar + bottom action bar).
 * 767 px is just under Tailwind's `md` (768 px), the breakpoint the sidebar already switches at.
 * https://developer.mozilla.org/en-US/docs/Web/API/Window/matchMedia
 */
const QUERY = '(max-width: 767px)'

const subscribe = (cb: () => void) => {
  const mql = window.matchMedia(QUERY)
  mql.addEventListener('change', cb)
  return () => mql.removeEventListener('change', cb)
}
const read = () => window.matchMedia(QUERY).matches

export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribe, read, () => false)
}
