import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { ErrorNotice } from '../../components/ErrorNotice'
import { ApiError } from '../../api/client'
import { ContactList } from './ContactList'
import { FieldControl } from './FieldControl'
import { useMasterWrites } from './api'
import type { FormValues, ResourceDef } from './types'

type Props<Row> = {
  def: ResourceDef<Row>
  onRemoved: () => void
  /** null = create a new row. */
  row: Row | null
  onSaved: (row: Row) => void
  onClose: () => void
  /** Frame classes from the screen (side panel). */
  className?: string
}

/** Create or edit one row. Field-level API errors (422) are shown under the matching control. */
export function ResourceForm<Row>({ def, row, onSaved, onClose, onRemoved, className = '' }: Props<Row>) {
  const editing = row !== null
  const writes = useMasterWrites(def)
  const [error, setError] = useState<unknown>(null)
  const [saved, setSaved] = useState(false)
  const {
    register,
    handleSubmit,
    reset,
    setError: setFieldError,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<FormValues>({
    resolver: zodResolver(typeof def.schema === 'function' ? def.schema(editing) : def.schema),
    defaultValues: row ? def.toForm(row) : def.empty,
  })

  const onSubmit = handleSubmit(async (v) => {
    setError(null)
    setSaved(false)
    try {
      const out = row ? await writes.update.mutateAsync({ row, v }) : await writes.create.mutateAsync(v)
      reset(def.toForm(out))
      setSaved(true)
      onSaved(out)
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const first = def.fields.find((f) => f.immutable)
        if (first) setFieldError(first.name, { message: e.message })
      }
      setError(e)
    }
  })

  const heading = row ? `Ubah ${def.code(row)}` : `Tambah ${def.noun}`
  const contacts = def.contacts
  const plain = def.fields.filter((f) => f.kind !== 'checkbox' && f.kind !== 'checks')
  const groups = def.fields.filter((f) => f.kind === 'checks')
  const checks = def.fields.filter((f) => f.kind === 'checkbox')

  return (
    <form onSubmit={onSubmit} noValidate aria-labelledby="form-title" className={`@container flex flex-col gap-4 rounded-[14px] border border-card-line bg-white p-5 ${className}`}>
      <div className="flex items-center gap-3">
        <h2 id="form-title" className="flex-1 text-base font-semibold">
          {heading}
        </h2>
        <button type="button" onClick={onClose} className="h-9 shrink-0 rounded-lg border border-input-line bg-white px-3 text-sm font-semibold hover:border-primary">
          Tutup panel
        </button>
      </div>

      <div className="grid gap-3 @md:grid-cols-2">
        {plain.map((f) => (
          <FieldControl key={f.name} def={f} id={`f-${f.name}`} register={register} errors={errors} editing={editing} />
        ))}
      </div>
      {groups.map((f) => (
        <FieldControl key={f.name} def={f} id={`f-${f.name}`} register={register} errors={errors} editing={editing} />
      ))}

      {contacts && (
        <ContactList
          rows={row ? contacts.list(row) : []}
          withRole={contacts.withRole}
          disabled={!row}
          onAdd={(c) => writes.addContact.mutateAsync({ row: row as Row, c })}
          onRemove={(id) => writes.removeContact.mutateAsync({ row: row as Row, id })}
        />
      )}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {checks.map((f) => (
          <FieldControl key={f.name} def={f} id={`f-${f.name}`} register={register} errors={errors} editing={editing} />
        ))}
      </div>

      <ErrorNotice error={error} />
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={isSubmitting || (editing && !isDirty)}
          className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-60"
        >
          {isSubmitting ? 'Menyimpan…' : editing ? 'Simpan perubahan' : `Tambah ${def.noun}`}
        </button>
        <p role="status" className="text-sm text-prio-green">
          {saved ? 'Tersimpan.' : ''}
        </p>
      </div>
      {row && def.Extra && <def.Extra row={row} onChange={(r) => (writes.put(r), reset(def.toForm(r)))} onRemoved={onRemoved} />}
    </form>
  )
}
