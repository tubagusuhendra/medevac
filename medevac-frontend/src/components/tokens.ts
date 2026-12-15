/**
 * Badge colours and labels from docs/design/HANDOFF_FRONTEND.md §3 (prototype-logic.js PRI/SEV/STC).
 * One place: components and screens read these, never hard-code a colour.
 */
export type Priority = 'P1' | 'P2' | 'P3' | 'P4'
export type Severity = 'Kritis' | 'Observasi' | 'Stabil'
export type DisplayStatus =
  | 'New'
  | 'Assigned'
  | 'Pending Information'
  | 'Info Returned'
  | 'Escalated'
  | 'In Progress'
  | 'Resolved'
  | 'Closed'

export const PRIORITY: Record<Priority, { label: string; cls: string; edge: string }> = {
  P1: { label: 'P1 Critical', cls: 'bg-p1 text-p1-text', edge: 'border-l-p1' },
  P2: { label: 'P2 High', cls: 'bg-p2 text-p2-text', edge: 'border-l-p2' },
  P3: { label: 'P3 Medium', cls: 'bg-p3 text-p3-text', edge: 'border-l-p3-edge' },
  P4: { label: 'P4 Low', cls: 'bg-p4 text-p4-text', edge: 'border-l-p4-edge' },
}

export const SEVERITY: Record<Severity, string> = {
  Kritis: 'bg-red-bg text-red-text',
  Observasi: 'bg-amber-bg text-amber-text',
  Stabil: 'bg-green-bg text-green-text',
}

export const STATUS: Record<DisplayStatus, string> = {
  New: 'bg-blue-bg text-blue-text',
  Assigned: 'bg-violet-bg text-violet-text',
  'Pending Information': 'bg-amber-bg text-amber-text',
  'Info Returned': 'bg-teal-bg text-teal-text',
  Escalated: 'bg-red-bg text-red-text',
  'In Progress': 'bg-yellow-bg text-yellow-text',
  Resolved: 'bg-green-bg text-green-text',
  Closed: 'bg-slate-bg text-slate-text',
}

export const STAGES = [
  'Assessment Masuk',
  'Alarm Center Review',
  'Clinical Decision',
  'Evacuation Coordination',
  'Hospital Handover',
  'Closed',
] as const
export type Workflow = (typeof STAGES)[number]

export type SlaKey = 'Response' | 'Review' | 'Decision' | 'Evac' | 'Handover'
export type SlaValue = { key: SlaKey; minutesLeft: number; done: boolean }

/** "45m", or "457h 19m" from 60 minutes on. */
const hm = (min: number) => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`)

/** prototype-logic.js slaChips: "Review: 15m left" / "Breached 7m" / "Selesai". */
export function slaText(v: SlaValue): string {
  if (v.done) return `${v.key}: Selesai`
  return v.minutesLeft < 0 ? `${v.key}: Breached ${hm(-v.minutesLeft)}` : `${v.key}: ${hm(v.minutesLeft)} left`
}
