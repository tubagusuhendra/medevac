import { useState, type FormEvent } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useRecordPosition, type PositionOut } from './api'
import { formatTime } from './labels'

const SOURCE: Record<PositionOut['source_type'], string> = { DEVICE: 'Perangkat GPS', MANUAL: 'Dicatat manual' }
const field = 'block h-10 w-full rounded-md border border-line bg-white px-3 text-sm'
const label = 'mb-1.5 block text-xs font-semibold text-ink-soft'

/** Latitude/longitude as the mockup shows them: decimal comma, 4 digits. */
const coord = (v: string) => Number(v).toLocaleString('id-ID', { minimumFractionDigits: 4, maximumFractionDigits: 4 })

/**
 * Vessel position when the case opened (DetailKasus.html, "Posisi kapal"). There is no GPS feed
 * yet, so most cases show "belum tersedia" and Alarm Center can type a position in.
 * Vessel coordinates only; no patient data.
 */
export function PositionCard({ caseId, position, canRecord }: { caseId: string; position: PositionOut | null; canRecord: boolean }) {
  const [open, setOpen] = useState(false)
  const record = useRecordPosition()

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const at = (f.get('measured_at') as string) || null
    record.mutate(
      { caseId, lat: (f.get('lat') as string).replace(',', '.'), lon: (f.get('lon') as string).replace(',', '.'), measuredAt: at ? new Date(at).toISOString() : null },
      { onSuccess: () => setOpen(false) },
    )
  }

  return (
    <div className="border-y border-line-soft py-4">
      <h3 className="text-sm font-semibold">Posisi kapal</h3>
      {position ? (
        <p className="mt-1.5 text-sm">
          <span className="tabular-nums">
            {coord(position.lat)}; {coord(position.lon)}
          </span>
          <span className="block text-xs text-muted">
            {SOURCE[position.source_type]}, diukur {formatTime(position.measured_at)}
          </span>
        </p>
      ) : (
        <p className="mt-1.5 text-sm text-muted">Posisi kapal belum tersedia.</p>
      )}

      {canRecord && !open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-2 min-h-6 text-sm font-semibold text-action underline underline-offset-2"
        >
          {position ? 'Catat posisi baru' : 'Catat posisi manual'}
        </button>
      )}
      {open && (
        <form onSubmit={submit} aria-label="Catat posisi manual" className="mt-3 flex flex-col gap-3 rounded-lg bg-canvas p-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="pos-lat" className={label}>
                Lintang
              </label>
              <input id="pos-lat" name="lat" inputMode="decimal" required placeholder="-1,2741" pattern="-?\d{1,2}([.,]\d{1,6})?" className={field} />
            </div>
            <div>
              <label htmlFor="pos-lon" className={label}>
                Bujur
              </label>
              <input id="pos-lon" name="lon" inputMode="decimal" required placeholder="117,3920" pattern="-?\d{1,3}([.,]\d{1,6})?" className={field} />
            </div>
          </div>
          <div>
            <label htmlFor="pos-at" className={label}>
              Waktu posisi
            </label>
            <input id="pos-at" name="measured_at" type="datetime-local" className={field} aria-describedby="pos-at-hint" />
            <p id="pos-at-hint" className="mt-1 text-xs text-muted">
              Kosongkan bila posisi saat ini.
            </p>
          </div>
          {record.error ? <ErrorNotice error={record.error} /> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="h-9 rounded-md px-3 text-sm font-semibold text-muted">
              Batal
            </button>
            <button
              type="submit"
              disabled={record.isPending}
              className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60"
            >
              Simpan posisi
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
