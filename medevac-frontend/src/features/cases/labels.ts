import type { CaseStatus } from './api'

/** API codes are English; UI labels Indonesian (CLAUDE.md rule 14, TECHNICAL.md §5). */
export const STATUS_LABEL: Record<CaseStatus, string> = {
  NEW: 'New',
  ASSIGNED: 'Assigned',
  PENDING_INFORMATION: 'Pending Information',
  ESCALATED: 'Escalated',
  IN_PROGRESS: 'In Progress',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
}

export const ASSIGNMENT_LABEL: Record<string, string> = {
  ASSIGNED: 'Ditugaskan',
  ACCEPTED: 'Diterima',
  IN_CONSULTATION: 'Konsultasi',
  COMPLETED: 'Selesai',
  REASSIGNED: 'Dialihkan',
  REJECTED: 'Ditolak',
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

/**
 * hh:mm:ss from `from` until `until` (the close time) or, while open, until `now`.
 * Never negative: the client clock may lag the server.
 */
export function elapsed(from: string, now: number, until?: string | null): string {
  const end = until ? Date.parse(until) : now
  const s = Math.max(0, Math.floor((end - Date.parse(from)) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}

export const EVENT_LABEL: Record<string, string> = {
  CREATE: 'Kasus dibuka',
  LINK_INTAKE: 'Laporan ditautkan ke kasus',
  VERIFY_VESSEL: 'Kapal dikonfirmasi',
  CLAIM: 'Diambil',
  TAKEOVER: 'Diambil alih',
  CHANGE_PRIORITY: 'Prioritas diubah',
  MARK_READY: 'Ditandai siap ditutup',
  CLOSE: 'Ditutup',
  REOPEN: 'Dibuka kembali',
  RESUME: 'Dilanjutkan',
  POSITION_RECORDED: 'Posisi kapal dicatat',
  DOCTOR_ASSIGNED: 'Dokter ditugaskan',
  DOCTOR_ACCEPT: 'Dokter menerima',
  DOCTOR_DECLINE: 'Dokter menolak',
  DOCTOR_START_CONSULT: 'Konsultasi dimulai',
  DOCTOR_COMPLETE: 'Konsultasi selesai',
  DOCTOR_REASSIGN: 'Dokter dialihkan',
}

export const TIME_SOURCE_LABEL: Record<string, string> = {
  SYSTEM: 'Sistem',
  REPORTED: 'Dilaporkan',
  ESTIMATED: 'Perkiraan',
}

const timeFmt = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
})
/** Local wall-clock time of the operator's browser, with zone (API values are UTC). */
export const formatTime = (iso: string): string => timeFmt.format(new Date(iso))
