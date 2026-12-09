import type { ReactNode } from 'react'

/** Key-value card (Summary, Assessment, Final Report). Empty values show "—". */
export function KvCard({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  return (
    <section className="min-w-0 rounded-xl border border-soft-line px-3.5 py-3">
      <h3 className="mb-1.5 text-sm font-semibold">{title}</h3>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-3 border-b border-soft-line py-2 text-[13px] last:border-b-0">
            <dt className="w-[42%] shrink-0 text-label">{k}</dt>
            <dd className="min-w-0 font-semibold break-words text-text">{v === '' || v == null ? '—' : v}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
