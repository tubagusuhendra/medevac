import type { CaseStatus } from './api'

/** API codes are English; UI labels Indonesian (CLAUDE.md rule 14, TECHNICAL.md §5). */
export const STATUS_LABEL: Record<CaseStatus, string> = {
  NEW_REPORT: 'Laporan masuk',
  AWAITING_PIC: 'Menunggu PIC',
  IN_PROGRESS: 'Dalam penanganan',
  READY_TO_CLOSE: 'Siap ditutup',
  CLOSED: 'Ditutup',
}

export const CHANNEL_LABEL: Record<string, string> = {
  QUICK_REPORT: 'Lapor Cepat',
  PHONE: 'Telepon',
  RADIO: 'Radio',
}

// TODO(SOP): priority codes are placeholders until ops + Pertamina decide (TECHNICAL.md §11).
export const PRIORITY_CLASS: Record<string, string> = {
  RED: 'bg-prio-red text-white',
  YELLOW: 'bg-prio-yellow-bg text-prio-yellow',
  GREEN: 'bg-prio-green-bg text-prio-green',
}

/** hh:mm:ss since `from`; never negative (client clock may lag the server). */
export function elapsed(from: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(from)) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}
