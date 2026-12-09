import { act } from '@testing-library/react'

/** Make the test screen phone-sized (true) or browser-sized (false), as if the window was resized. */
export function setPhone(phone: boolean): void {
  const g = globalThis as unknown as { __screen: { phone: boolean }; __screenListeners: Set<() => void> }
  g.__screen.phone = phone
  act(() => g.__screenListeners.forEach((l) => l()))
}
