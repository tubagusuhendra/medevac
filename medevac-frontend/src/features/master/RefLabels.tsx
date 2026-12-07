import { useOptions } from './api'

/** Show reference codes as their Indonesian labels (the API stores English codes, rule 14). */
export function RefLabels({ group, codes }: { group: string; codes: string[] }) {
  const { options } = useOptions(`ref:${group}`)
  if (codes.length === 0) return '–'
  const label = (c: string) => options.find((o) => o.value === c)?.label ?? c
  return codes.map(label).join(', ')
}
