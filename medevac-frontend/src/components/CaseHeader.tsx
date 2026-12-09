import type { ReactNode } from 'react'
import { PriorityBadge, SeverityBadge, StatusBadge } from './Badges'
import { SlaChips } from './SlaChips'
import { WorkflowStepper } from './WorkflowStepper'
import type { DisplayStatus, Priority, Severity, SlaValue, Workflow } from './tokens'

/**
 * Dark green case card on top of every workspace (§2 CaseHeader, prototype "EMERGENCY CASE").
 * `eyebrow` changes per screen (EMERGENCY CASE, CLINICAL DECISION); `action` is the main button.
 */
export function CaseHeader({
  eyebrow = 'EMERGENCY CASE',
  caseNumber,
  title,
  subtitle,
  status,
  priority,
  severity,
  workflow,
  sla,
  meta,
  action,
}: {
  eyebrow?: string
  caseNumber: string
  /** Big line: patient name (Alarm Center) or "nama · site" (Site Medic). */
  title?: string
  subtitle?: string
  status: DisplayStatus
  priority: Priority
  severity: Severity
  workflow: Workflow
  sla?: SlaValue[]
  /** Small lines on the right, e.g. "Doctor: …", "Updated …". */
  meta?: ReactNode
  action?: ReactNode
}) {
  return (
    <section
      aria-label={`Case ${caseNumber}`}
      className="flex flex-col gap-3.5 rounded-[18px] bg-linear-135 from-header-from to-header-to px-5 pt-4.5 pb-4 text-white"
    >
      <div className="flex flex-wrap items-start gap-2.5">
        <div className="min-w-0 flex-[1_1_260px]">
          <p className="text-[10px] font-semibold tracking-[.14em] opacity-80">{eyebrow}</p>
          <p className="font-mono text-[26px] font-semibold">{caseNumber}</p>
          {title && <h2 className="font-display text-xl font-bold">{title}</h2>}
          {subtitle && <p className="text-sm opacity-90">{subtitle}</p>}
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="flex flex-wrap justify-end gap-1.5">
            <StatusBadge status={status} />
            <PriorityBadge priority={priority} />
            <SeverityBadge severity={severity} />
          </div>
          {meta && <div className="text-right text-xs opacity-90">{meta}</div>}
          {action}
        </div>
      </div>
      {sla && <SlaChips items={sla} />}
      <WorkflowStepper current={workflow} />
    </section>
  )
}
