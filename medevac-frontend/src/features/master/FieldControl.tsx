import type { FieldErrors, UseFormRegister } from 'react-hook-form'
import { useOptions } from './api'
import type { FieldDef, FormValues } from './types'

const control = 'block h-10 w-full min-w-0 rounded-lg border border-input-line bg-white px-3 text-sm aria-invalid:border-danger disabled:bg-input-disabled disabled:text-label'
const label = 'label-caps mb-1.5 block'

type Props = {
  def: FieldDef
  id: string
  register: UseFormRegister<FormValues>
  errors: FieldErrors<FormValues>
  /** Locked fields are read-only when editing an existing row. */
  editing: boolean
}

/** One form control, rendered from its definition: text, select, checkbox, or checkbox group. */
export function FieldControl({ def, id, register, errors, editing }: Props) {
  const { options, loading } = useOptions(def.options)
  const error = errors[def.name]?.message as string | undefined
  const describedBy = [error ? `${id}-err` : '', def.hint ? `${id}-hint` : ''].filter(Boolean).join(' ') || undefined
  const locked = def.immutable && editing
  if (def.createOnly && editing) return null

  if (def.kind === 'checkbox') {
    return (
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4" {...register(def.name)} />
        {def.label}
      </label>
    )
  }

  if (def.kind === 'checks') {
    return (
      <fieldset className="min-w-0 border-0 p-0">
        <legend className={label}>{def.label}</legend>
        {loading ? (
          <p className="text-sm text-muted">Memuat pilihan…</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {options.map((o) => (
              <label key={o.value} className="inline-flex items-center gap-1.5 rounded-full border border-input-line px-2.5 py-1.5 text-sm has-checked:border-action has-checked:bg-info-bg">
                <input type="checkbox" value={o.value} className="size-4" {...register(def.name)} />
                {o.label}
              </label>
            ))}
          </div>
        )}
      </fieldset>
    )
  }

  return (
    <div className="min-w-0">
      <label htmlFor={id} className={label}>
        {def.label}
      </label>
      {def.kind === 'select' ? (
        // key: remount once options arrive so react-hook-form re-applies the saved value to the new <option>s.
        <select key={loading ? 'loading' : 'ready'} id={id} className={control} aria-invalid={!!error} aria-describedby={describedBy} disabled={locked || loading} {...register(def.name)}>
          {loading ? (
            <option value="">Memuat…</option>
          ) : (
            <>
              <option value="">{def.emptyLabel ?? 'Pilih…'}</option>
              {options.map((o) => (
                <option key={o.value || 'none'} value={o.value}>
                  {o.label}
                </option>
              ))}
            </>
          )}
        </select>
      ) : (
        <input
          id={id}
          type={def.kind === 'datetime' ? 'datetime-local' : def.kind === 'password' ? 'password' : 'text'}
          className={control}
          inputMode={def.inputMode}
          autoComplete={def.kind === 'password' ? 'new-password' : (def.autoComplete ?? 'off')}
          readOnly={locked}
          disabled={locked}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          {...register(def.name)}
        />
      )}
      {def.hint && !error && !locked && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">
          {def.hint}
        </p>
      )}
      {error && (
        <p id={`${id}-err`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
