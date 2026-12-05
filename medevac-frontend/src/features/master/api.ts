import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '../../api/client'
import type { ContactInput, FormValues, Option, ResourceDef } from './types'

/** Master lists are small and loaded whole (API caps at 500); searching happens in the browser. */
export const masterKey = (slug: string) => ['master', slug] as const

export function useMasterList<Row>(def: ResourceDef<Row>) {
  return useQuery({ queryKey: masterKey(def.slug), queryFn: def.adapter.list })
}

/** Replace one row in the cached list with the server's reply (every write returns the full row). */
export function useMasterWrites<Row>(def: ResourceDef<Row>) {
  const qc = useQueryClient()
  const key = masterKey(def.slug)
  const put = (row: Row) =>
    qc.setQueryData<Row[]>(key, (old = []) => {
      const id = def.rowKey(row)
      return old.some((r) => def.rowKey(r) === id) ? old.map((r) => (def.rowKey(r) === id ? row : r)) : [...old, row]
    })
  const done = (row: Row) => {
    put(row)
    // Other screens (queue vessel picker, priorities) read the same masters.
    void qc.invalidateQueries({ queryKey: ['vessels'] })
    void qc.invalidateQueries({ queryKey: ['ref-codes'] })
    void qc.invalidateQueries({ queryKey: ['master-options'] })
    return row
  }
  const { adapter } = def
  const remove = (row: Row) => qc.setQueryData<Row[]>(key, (old = []) => old.filter((r) => def.rowKey(r) !== def.rowKey(row)))
  return {
    put: done,
    remove,
    create: useMutation({ mutationFn: (v: FormValues) => adapter.create(v).then(done) }),
    update: useMutation({ mutationFn: ({ row, v }: { row: Row; v: FormValues }) => adapter.update(row, v).then(done) }),
    addContact: useMutation({
      mutationFn: ({ row, c }: { row: Row; c: ContactInput }) => {
        if (!adapter.addContact) throw new Error('contacts not supported')
        return adapter.addContact(row, c).then(done)
      },
    }),
    removeContact: useMutation({
      mutationFn: ({ row, id }: { row: Row; id: string }) => {
        if (!adapter.removeContact) throw new Error('contacts not supported')
        return adapter.removeContact(row, id).then(done)
      },
    }),
  }
}

/** Options for a select/checks field: static list, `ref:GROUP` reference codes, or `ref:@operators|@vessels|@doctors`. */
export function useOptions(source: Option[] | `ref:${string}` | undefined): { options: Option[]; loading: boolean } {
  const ref = typeof source === 'string' ? source.slice(4) : null
  const q = useQuery({
    queryKey: ['master-options', ref],
    enabled: ref !== null,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Option[]> => {
      if (ref === '@vessels') {
        const rows = await unwrap(api.GET('/v1/vessels', { params: { query: { status: 'active' } } }))
        return rows.map((v) => ({ value: v.id, label: `${v.code} · ${v.name}` }))
      }
      if (ref === '@doctors') {
        const rows = await unwrap(api.GET('/v1/users'))
        return rows.filter((u) => u.is_active && u.scopes.some((s) => s.role_code === 'DOCTOR')).map((u) => ({ value: u.id, label: u.full_name }))
      }
      if (ref === '@operators') {
        const rows = await unwrap(api.GET('/v1/asset-operators', { params: { query: { status: 'active' } } }))
        return rows.map((o) => ({ value: o.id, label: `${o.code} · ${o.name}` }))
      }
      const rows = await unwrap(api.GET('/v1/ref-codes', { params: { query: { group: ref! } } }))
      return rows.map((r) => ({ value: r.code, label: r.label }))
    },
  })
  if (ref === null) return { options: (source as Option[] | undefined) ?? [], loading: false }
  return { options: q.data ?? [], loading: q.isPending }
}
