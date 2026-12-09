import { PRIORITY, SEVERITY, STATUS, type DisplayStatus, type Priority, type Severity } from './tokens'

const base = 'inline-flex items-center rounded-md px-2 py-0.5 text-xs whitespace-nowrap'

export function PriorityBadge({ priority }: { priority: Priority }) {
  return <span className={`${base} font-bold ${PRIORITY[priority].cls}`}>{PRIORITY[priority].label}</span>
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`${base} font-semibold ${SEVERITY[severity]}`}>{severity}</span>
}

/** `short` = queue card wording ("In prog."). */
export function StatusBadge({ status, short }: { status: DisplayStatus; short?: boolean }) {
  return <span className={`${base} font-semibold ${STATUS[status]}`}>{short && status === 'In Progress' ? 'In prog.' : status}</span>
}
