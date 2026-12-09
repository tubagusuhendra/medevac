/**
 * List + side panel pattern (TECHNICAL.md "Pola layar CRUD"): queue, master data, Lapor Cepat.
 * Shared class names so every list screen behaves the same: the row opens a right-hand panel that
 * stays in view while the list scrolls; the row's number links to the full page when one exists.
 */
import type React from 'react'

/** Clicking a row opens the side panel; links, buttons and menus inside the row keep their own job. */
export const onRowClick = (open: () => void) => (e: React.MouseEvent) => {
  if (!(e.target as HTMLElement).closest('a, button, select, input, [role=menu]')) open()
}

/** Page shape: list on the left, side panel on the right from 1360 px (stacked below on narrower screens). */
export const listPanelLayout = 'flex flex-col gap-6 min-[1360px]:flex-row min-[1360px]:items-start'

/**
 * Right-hand side panel: sticks to the top while the list scrolls and scrolls on its own if taller
 * than the window. Width steps up on wide monitors so it never looks squeezed next to a big table.
 */
export const sidePanel =
  'flex w-full max-w-2xl min-w-0 flex-col rounded-[14px] border border-card-line bg-white min-[1360px]:sticky min-[1360px]:top-24 min-[1360px]:max-h-[calc(100dvh-7.5rem)] min-[1360px]:overflow-y-auto min-[1360px]:w-96 min-[1360px]:shrink-0 2xl:w-110 min-[1920px]:w-120'

/** Selected-row highlight used by every list. */
export const selectedRow = 'bg-info-bg shadow-[inset_3px_0_0_var(--color-action)]'
