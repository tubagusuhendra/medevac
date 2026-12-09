import { slaText, type SlaValue } from './tokens'

export function SlaChips({ items }: { items: SlaValue[] }) {
  return (
    <ul aria-label="SLA" className="flex flex-wrap gap-1.5">
      {items.map((v) => (
        <li
          key={v.key}
          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
            v.done ? 'bg-green-bg text-green-text' : v.minutesLeft < 0 ? 'bg-red-bg text-red-text' : 'bg-sky-bg text-sky-text'
          }`}
        >
          {slaText(v)}
        </li>
      ))}
    </ul>
  )
}
