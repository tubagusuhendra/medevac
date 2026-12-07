import { useState, type FormEvent } from 'react'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useAssignDoctor, useOnDuty, type CaseOut } from './api'
import { ASSIGNMENT_LABEL } from './labels'

const field = 'block h-10 w-full rounded-md border border-line bg-white px-3 text-sm'
const label = 'mb-1.5 block text-xs font-semibold text-ink-soft'
const DUTY: Record<string, string> = { MAIN: 'utama', BACKUP: 'cadangan' }

/**
 * Doctor on the case (DetailKasus.html "Dokter"). Alarm Center picks from the doctors on duty: the
 * main doctor is preselected as a suggestion but the operator chooses (nothing is assigned by itself).
 * A case needs a PIC first (server rule), so the form only appears once someone claimed it.
 */
export function DoctorCard({ c, canAssign }: { c: CaseOut; canAssign: boolean }) {
  const [mode, setMode] = useState<'assign' | 'reassign' | null>(null)
  const { assign, reassign } = useAssignDoctor(c.id)
  const duty = useOnDuty(c.vessel?.id, mode !== null)
  const active = c.doctor
  const assignable = c.operational_status === 'IN_PROGRESS' && !!c.pic
  const choices = (duty.data ?? []).filter((d) => d.id !== active?.doctor_id)
  const error = assign.error ?? reassign.error

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const doctorId = f.get('doctor') as string
    const done = { onSuccess: () => setMode(null) }
    if (mode === 'reassign' && active) {
      reassign.mutate({ assignmentId: active.assignment_id, doctorId, reason: (f.get('reason') as string).trim() }, done)
    } else {
      assign.mutate(doctorId, done)
    }
  }

  return (
    <div className="border-y border-line-soft py-4">
      <h3 className="text-sm font-semibold">Dokter</h3>
      {active ? (
        <p className="mt-1.5 text-sm">
          {active.full_name}
          <span className="block text-xs text-muted">{ASSIGNMENT_LABEL[active.status]}</span>
        </p>
      ) : (
        <p className="mt-1.5 text-sm text-muted">
          {!canAssign
            ? 'Tidak ada dokter aktif pada kasus ini.'
            : assignable
              ? 'Belum ada dokter ditugaskan.'
              : 'Dokter dapat ditugaskan setelah kasus diambil PIC.'}
        </p>
      )}

      {canAssign && assignable && mode === null && (
        <button
          type="button"
          onClick={() => setMode(active ? 'reassign' : 'assign')}
          className="mt-2 min-h-6 text-sm font-semibold text-action underline underline-offset-2"
        >
          {active ? 'Alihkan dokter' : 'Tugaskan dokter'}
        </button>
      )}

      {mode && (
        <form onSubmit={submit} aria-label={mode === 'reassign' ? 'Alihkan dokter' : 'Tugaskan dokter'} className="mt-3 flex flex-col gap-3 rounded-lg bg-canvas p-3">
          <div>
            <label htmlFor="doc-pick" className={label}>
              Dokter jaga
            </label>
            {duty.isPending ? (
              <p role="status" className="text-sm text-muted">
                Memuat dokter jaga…
              </p>
            ) : choices.length === 0 ? (
              <p role="status" className="text-sm text-danger">
                Tidak ada dokter jaga yang tersedia untuk kapal ini.
              </p>
            ) : (
              // First entry is the main doctor (API order); preselected as a suggestion only.
              <select id="doc-pick" name="doctor" required defaultValue={choices[0].id} className={field}>
                {choices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.full_name} ({DUTY[d.duty_type]}){d.busy ? ', sedang menangani kasus lain' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
          {mode === 'reassign' && (
            <div>
              <label htmlFor="doc-reason" className={label}>
                Alasan (wajib)
              </label>
              <textarea id="doc-reason" name="reason" required maxLength={1000} rows={2} className={`${field} h-auto py-2`} />
            </div>
          )}
          {error ? <ErrorNotice error={error} /> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setMode(null)} className="h-9 rounded-md px-3 text-sm font-semibold text-muted">
              Batal
            </button>
            <button
              type="submit"
              disabled={assign.isPending || reassign.isPending || choices.length === 0}
              className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60"
            >
              {mode === 'reassign' ? 'Alihkan' : 'Tugaskan'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
