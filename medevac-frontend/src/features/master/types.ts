import type { ComponentType, ReactNode } from 'react'
import type { ZodType } from 'zod'

/** Every form control holds a string, boolean, or string[] (checkbox groups); adapters convert. */
export type FormValues = Record<string, string | boolean | string[]>

export type Option = { value: string; label: string }

export type FieldDef = {
  name: string
  label: string
  kind: 'text' | 'select' | 'checkbox' | 'checks' | 'datetime' | 'password'
  /** Static options, or `ref:GROUP` = active reference codes loaded from the API. */
  options?: Option[] | `ref:${string}`
  /** Entered on create, read-only on edit (codes, registration). */
  immutable?: boolean
  /** Only on the create form (initial password). */
  createOnly?: boolean
  /** Label of the empty choice of a select (default "Pilih…"), e.g. "Semua kapal". */
  emptyLabel?: string
  hint?: string
  inputMode?: 'tel' | 'email' | 'decimal' | 'numeric'
  autoComplete?: string
}

export type ContactRow = { id: string; name: string; role?: string | null; phone: string }
export type ContactInput = { name: string; role: string; phone: string }

/** Typed calls into the generated API client; each resource supplies its own. */
export type Adapter<Row> = {
  list: () => Promise<Row[]>
  create: (v: FormValues) => Promise<Row>
  update: (row: Row, v: FormValues) => Promise<Row>
  addContact?: (row: Row, c: ContactInput) => Promise<Row>
  removeContact?: (row: Row, contactId: string) => Promise<Row>
}

/** One master-data screen, configured by data (mockup MasterData.html). */
export type ResourceDef<Row> = {
  slug: string
  /** Sub-menu label. */
  menu: string
  /** Singular noun for buttons and headings, e.g. "RS". */
  noun: string
  searchPlaceholder: string
  columns: { label: string; cell: (r: Row) => ReactNode }[]
  fields: FieldDef[]
  /** A function when create and edit validate differently (e.g. password only on create). */
  schema: ZodType<FormValues, FormValues> | ((editing: boolean) => ZodType<FormValues, FormValues>)
  empty: FormValues
  toForm: (r: Row) => FormValues
  rowKey: (r: Row) => string
  /** Human code shown in headings, e.g. "RS-BPN-002". */
  code: (r: Row) => string
  isActive: (r: Row) => boolean
  searchText: (r: Row) => string
  contacts?: { list: (r: Row) => ContactRow[]; withRole: boolean }
  /** Status column + filter wording; default ["Aktif", "Nonaktif"]. */
  statusLabels?: [on: string, off: string]
  /** false = rows come from another screen (no "Tambah" button), e.g. gateway settings per vessel. */
  canCreate?: boolean
  /** Extra items in the row's "⋯" menu, e.g. delete. `done` drops the row from the list and closes the panel. */
  rowActions?: (r: Row, done: () => void) => { label: string; onSelect: () => void }[]
  /** Extra section under the form of a saved row (role scopes, device placement, delete). */
  Extra?: ComponentType<ExtraProps<Row>>
  adapter: Adapter<Row>
}

/** `onChange`: the server's new copy of the row; `onRemoved`: the row is gone (deleted). */
export type ExtraProps<Row> = { row: Row; onChange: (row: Row) => void; onRemoved: () => void }
