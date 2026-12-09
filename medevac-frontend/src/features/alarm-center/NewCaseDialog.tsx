import { useEffect, useRef, useState } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useAuth } from '../auth/AuthProvider'
import { useVessels } from '../cases/api'

const control = 'h-10 w-full rounded-lg border border-input-line bg-white px-3 text-sm'
const btn = 'h-10 rounded-lg px-4 text-sm font-semibold disabled:opacity-50'

/**
 * "+ New Emergency Case" from the Alarm Center (ACS-01..03). The vessel defaults to the active scope's
 * vessel and can be changed to any vessel the scope covers; a scope for all vessels must pick one. One
 * field and one button, so reporting an emergency is never slowed down. Native <dialog> (modal, Esc closes).
 */
export function NewCaseDialog({
  pending,
  error,
  onCancel,
  onCreate,
}: {
  pending: boolean
  error: unknown
  onCancel: () => void
  onCreate: (vesselId: string) => void
}) {
  const { session } = useAuth()
  const scopeVessel = session?.context?.vessel_id ?? ''
  const vessels = useVessels()
  const [vessel, setVessel] = useState(scopeVessel)
  const ref = useRef<HTMLDialogElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)

  useEffect(() => {
    ref.current?.showModal()
    selectRef.current?.focus()
  }, [])

  return (
    <dialog
      ref={ref}
      aria-labelledby="new-case-title"
      onCancel={(e) => (e.preventDefault(), !pending && onCancel())}
      onClick={(e) => e.target === ref.current && !pending && onCancel()}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-[14px] border border-card-line bg-white p-0 text-text shadow-xl backdrop:bg-ink/50"
    >
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (vessel) onCreate(vessel)
        }}
      >
        <div>
          <h2 id="new-case-title" className="font-semibold">
            New Emergency Case
          </h2>
          <p className="mt-1 text-sm text-label">Kasus dibuat atas nama Anda sebagai Site Medic, dan otomatis menjadi milik Anda saat dikirim.</p>
        </div>
        <div>
          <label htmlFor="nc-vessel" className="label-caps mb-1.5 block">
            Kapal / lokasi
          </label>
          <select id="nc-vessel" ref={selectRef} className={control} value={vessel} onChange={(e) => setVessel(e.target.value)} disabled={vessels.isPending}>
            {!scopeVessel && <option value="">Pilih kapal…</option>}
            {(vessels.data ?? []).map((v: { id: string; code: string; name: string }) => (
              <option key={v.id} value={v.id}>
                {v.code} · {v.name}
                {v.id === scopeVessel ? ' (kapal Anda)' : ''}
              </option>
            ))}
          </select>
          <ErrorNotice error={vessels.error} />
        </div>
        <ErrorNotice error={error} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onCancel} disabled={pending} className={`${btn} border border-input-line bg-white hover:border-primary`}>
            Batal
          </button>
          <button type="submit" disabled={pending || !vessel} className={`${btn} bg-primary text-white hover:bg-primary-hover`}>
            {pending ? 'Membuat…' : 'Buat draft'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
