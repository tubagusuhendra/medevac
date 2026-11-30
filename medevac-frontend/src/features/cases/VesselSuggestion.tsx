import { useEffect, useState } from 'react'
import { useVessels } from './api'

function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/** Suggest vessels registered for the caller's number. Never selects automatically. */
export function VesselSuggestion({
  phone,
  selected,
  onPick,
}: {
  phone: string
  selected: string
  onPick: (vesselId: string) => void
}) {
  const debounced = useDebounced(phone.trim())
  const enabled = debounced.length >= 4
  const found = useVessels(enabled ? debounced : undefined)
  const list = enabled ? (found.data ?? []) : []

  return (
    <div role="status" aria-live="polite">
      {list.length > 0 && (
        <div className="mb-4 rounded-lg border border-info-line bg-info-bg p-3 text-sm">
          <p className="font-semibold text-action-hover">Saran dari nomor: {list.map((s) => s.code).join(', ')}</p>
          <p className="mt-1 text-ink-soft">
            {list.length > 1
              ? 'Nomor ini terdaftar di lebih dari satu kapal. Pilih kapal secara eksplisit.'
              : 'Pastikan kapal dengan pelapor sebelum memilih.'}
          </p>
          {list.length === 1 && selected !== list[0].id && (
            <button
              type="button"
              className="mt-2 min-h-6 text-sm font-semibold text-action underline underline-offset-2"
              onClick={() => onPick(list[0].id)}
            >
              Pilih {list[0].code}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
