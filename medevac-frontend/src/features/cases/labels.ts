/** Shared formatting for case screens (UI labels live next to their screen). */
const timeFmt = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
})
/** Local wall-clock time of the operator's browser, with zone (API values are UTC). */
export const formatTime = (iso: string): string => timeFmt.format(new Date(iso))
