import type { ReactNode } from 'react'
import type { ZodType } from 'zod'

/** Every form control holds a string, boolean, or string[] (checkbox groups); adapters convert. */
export type FormValues = Record<string, string | boolean | string[]>

export type Option = { value: string; label: string }

export type FieldDef = {
  name: string
  label: string
  kind: 'text' | 'select' | 'checkbox' | 'checks'
  /** Static options, or `ref:GROUP` = active reference codes loaded from the API. */
  options?: Option[] | `ref:${string}`
  /** Entered on create, read-only on edit (codes, registration). */
  immutable?: boolean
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
  schema: ZodType<FormValues, FormValues>
  empty: FormValues
  toForm: (r: Row) => FormValues
  rowKey: (r: Row) => string
  /** Human code shown in headings, e.g. "RS-BPN-002". */
  code: (r: Row) => string
  isActive: (r: Row) => boolean
  searchText: (r: Row) => string
  contacts?: { list: (r: Row) => ContactRow[]; withRole: boolean }
  adapter: Adapter<Row>
}
