import type { ReactNode } from 'react'

export type Column<T> = { key: string; header: string; cell: (row: T) => ReactNode }

/** Plain table (Work Log, Audit Trail, Reports). Scrolls sideways inside its box on small screens. */
export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  empty = 'Tidak ada data.',
}: {
  caption: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  empty?: string
}) {
  if (rows.length === 0) return <p className="py-4 text-sm text-label">{empty}</p>
  return (
    // Focusable so keyboard users can scroll a wide table (axe scrollable-region-focusable).
    <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full border-collapse text-[13px]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-soft-line text-left">
            {columns.map((c) => (
              <th key={c.key} scope="col" className="label-caps px-2.5 py-2 whitespace-nowrap">
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-b border-soft-line align-top last:border-b-0">
              {columns.map((c) => (
                <td key={c.key} className="px-2.5 py-2">
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
