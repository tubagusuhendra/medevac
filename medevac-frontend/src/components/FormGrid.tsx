import type { FieldErrors, FieldPath, FieldValues, UseFormRegister } from 'react-hook-form'

/** A field definition, as listed per screen in HANDOFF §6 (label, kind, options). */
export type FieldDef<T extends FieldValues> = {
  name: FieldPath<T>
  label: string
  kind?: 'text' | 'textarea' | 'select' | 'number' | 'datetime-local'
  options?: { value: string; label: string }[]
  placeholder?: string
  /** Spans the whole row (long text). */
  wide?: boolean
}

const control =
  'block w-full rounded-lg border border-input-line bg-white px-3 text-sm text-text disabled:bg-input-disabled disabled:text-label aria-invalid:border-red-text'

/**
 * Renders field definitions with react-hook-form `register` (RHF 7.92). `columns` = 2 or 3 per row on
 * wide screens, 1 on phones. `disabled` locks every field (read-only case, §6.2 "not editable").
 */
export function FormGrid<T extends FieldValues>({
  fields,
  register,
  errors,
  disabled,
  columns = 2,
  idPrefix = 'f',
}: {
  fields: FieldDef<T>[]
  register: UseFormRegister<T>
  errors?: FieldErrors<T>
  disabled?: boolean
  columns?: 2 | 3
  idPrefix?: string
}) {
  const grid = columns === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'
  return (
    <div className={`grid grid-cols-1 gap-3.5 ${grid}`}>
      {fields.map((f) => {
        const id = `${idPrefix}-${String(f.name).replace(/\./g, '-')}`
        const err = errors?.[f.name as keyof FieldErrors<T>]?.message as string | undefined
        const a11y = { id, disabled, 'aria-invalid': !!err, 'aria-describedby': err ? `${id}-err` : undefined }
        return (
          <div key={id} className={f.wide ? 'md:col-span-full' : ''}>
            <label htmlFor={id} className="label-caps mb-1.5 block">
              {f.label}
            </label>
            {f.kind === 'textarea' ? (
              <textarea rows={3} placeholder={f.placeholder} className={`${control} py-2`} {...a11y} {...register(f.name)} />
            ) : f.kind === 'select' ? (
              <select className={`${control} h-10`} {...a11y} {...register(f.name)}>
                <option value="">{f.placeholder ?? 'Pilih…'}</option>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input type={f.kind ?? 'text'} placeholder={f.placeholder} className={`${control} h-10`} {...a11y} {...register(f.name)} />
            )}
            {err && (
              <p id={`${id}-err`} className="mt-1 text-xs text-red-text">
                {err}
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}
