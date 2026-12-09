import { STAGES, type Workflow } from './tokens'

/** The six stages (§3 stepper): current = blue fill, done = blue text, later = slate. */
export function WorkflowStepper({ current }: { current: Workflow }) {
  const idx = STAGES.indexOf(current)
  return (
    <ol aria-label="Workflow" className="flex flex-wrap gap-1 rounded-[10px] bg-white p-2">
      {STAGES.map((s, i) => (
        <li
          key={s}
          aria-current={i === idx ? 'step' : undefined}
          className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${
            i === idx ? 'bg-step-active text-white' : i < idx ? 'text-step-done' : 'text-step-todo'
          }`}
        >
          {i < idx && <span className="sr-only">Selesai: </span>}
          {s}
        </li>
      ))}
    </ol>
  )
}
