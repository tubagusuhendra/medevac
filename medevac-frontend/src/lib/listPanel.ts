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
 * than the window. From 1360 px its width comes from <ResizableAside side="right"> (drag the left edge);
 * below that it is full width, stacked under the list.
 */
export const sidePanel =
  'w-full max-w-2xl min-w-0 flex-col rounded-[14px] border border-card-line bg-white min-[1360px]:max-w-none min-[1360px]:sticky min-[1360px]:top-24 min-[1360px]:max-h-[calc(100dvh-7.5rem)]'

/** Same placement, without a box of its own: for a wrapper around a component that draws the box (the form). */
export const sidePanelFrame =
  'w-full max-w-2xl min-w-0 min-[1360px]:max-w-none min-[1360px]:sticky min-[1360px]:top-24 min-[1360px]:max-h-[calc(100dvh-7.5rem)] min-[1360px]:overflow-y-auto'

/**
 * Default and limits of the right-hand panel width (px); the old fixed steps were 384 / 440 / 480.
 * `max` also leaves the list at least `LIST_MIN` px (menu 248 + paddings + list), so widening the form
 * can never squeeze the table until columns are cut.
 */
export const SIDE_PANEL_WIDTH = { default: 440, min: 320, max: 720 } as const
export const LIST_MIN = 640

/** Selected-row highlight used by every list. */
export const selectedRow = 'bg-info-bg shadow-[inset_3px_0_0_var(--color-action)]'
