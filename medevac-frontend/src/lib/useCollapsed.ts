import { useCallback, useSyncExternalStore } from 'react'

/**
 * Sidebar collapsed flag, kept per browser so the choice survives reloads. This is a UI preference
 * only (no token, no patient data), so localStorage is fine here (CLAUDE.md rule 4 is about tokens).
 * Read through useSyncExternalStore so two tabs and the toggle stay consistent.
 */
const KEY = 'medsa.sidebar.collapsed'
const listeners = new Set<() => void>()

const read = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false // storage blocked (private mode): just not remembered
  }
}
const subscribe = (cb: () => void) => {
  listeners.add(cb)
  window.addEventListener('storage', cb)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('storage', cb)
  }
}

export function useCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => false)
  const toggle = useCallback(() => {
    try {
      localStorage.setItem(KEY, read() ? '0' : '1')
    } catch {
      /* not remembered */
    }
    listeners.forEach((l) => l())
  }, [])
  return [collapsed, toggle]
}
