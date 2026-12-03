import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useCaseAction, usePriorities, useVessels, type CaseActionIn, type CaseOut } from './api'

type Action = CaseActionIn['action']
type Spec = { label: string; reason?: true; priority?: true; followUp?: true; vessel?: true; primary?: true }

// Mirrors app/domain/state_machines.py. UI hint only; the backend validates every transition.
const BY_STATUS: Partial<Record<CaseOut['operational_status'], Action[]>> = {
  NEW_REPORT: ['VERIFY_VESSEL'],
  AWAITING_PIC: ['CLAIM'],
  IN_PROGRESS: ['MARK_READY', 'CHANGE_PRIORITY', 'TAKEOVER'],
  READY_TO_CLOSE: ['CLOSE', 'RESUME'],
  CLOSED: ['REOPEN'],
}
const SPEC: Partial<Record<Action, Spec>> = {
  VERIFY_VESSEL: { label: 'Konfirmasi kapal', vessel: true, primary: true },
  CLAIM: { label: 'Ambil kasus (saya)', primary: true },
  MARK_READY: { label: 'Tandai siap ditutup' },
  CHANGE_PRIORITY: { label: 'Ubah prioritas', reason: true, priority: true },
  TAKEOVER: { label: 'Ambil alih', reason: true },
  CLOSE: { label: 'Tutup kasus', reason: true, followUp: true },
  RESUME: { label: 'Lanjutkan penanganan', reason: true },
  REOPEN: { label: 'Buka kembali', reason: true },
}

const field = 'block h-10 w-full rounded-md border border-line bg-white px-3 text-sm'
const label = 'mb-1.5 block text-xs font-semibold text-ink-soft'

/** Status actions for the selected case, including claim ("assign to me") and vessel confirmation. */
export function CaseActions({ c }: { c: CaseOut }) {
  const { session } = useAuth()
  const act = useCaseAction()
  const priorities = usePriorities()
  const vessels = useVessels()
  const [open, setOpen] = useState<Action | null>(null)
  const isPic = c.pic?.id === session?.user.id
  const actions = (BY_STATUS[c.operational_status] ?? []).filter((a) =>
    a === 'MARK_READY' ? isPic : a === 'TAKEOVER' ? !isPic : true,
  )
  if (actions.length === 0) return null

  const run = (body: CaseActionIn) => act.mutate({ caseId: c.id, body }, { onSuccess: () => setOpen(null) })

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const get = (k: string) => (f.get(k) as string | null)?.trim() || null
    run({ action: open!, reason: get('reason'), priority_code: get('priority_code'), follow_up: get('follow_up'), vessel_id: get('vessel_id') })
  }
  // A form opens for anything that needs input; plain actions run straight away.
  const needsForm = (a: Action) => !!(SPEC[a]?.reason || SPEC[a]?.vessel)
  const spec = open ? SPEC[open] : undefined

  return (
    <div className="flex flex-col gap-3 border-b border-line-soft pb-4">
      <h3 className="text-sm font-semibold">Aksi</h3>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <button
            key={a}
            type="button"
            aria-expanded={needsForm(a) ? open === a : undefined}
            disabled={act.isPending}
            onClick={() => (needsForm(a) ? setOpen(open === a ? null : a) : run({ action: a }))}
            className={
              SPEC[a]?.primary
                ? 'h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60'
                : 'h-9 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action disabled:opacity-60 aria-expanded:border-action'
            }
          >
            {SPEC[a]?.label ?? a}
          </button>
        ))}
      </div>

      {open && spec && (
        <form onSubmit={submit} aria-label={spec.label} className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
          {spec.vessel && (
            <div>
              <label htmlFor="act-vessel" className={label}>
                Kapal (sudah dikonfirmasi dengan pelapor)
              </label>
              <select id="act-vessel" name="vessel_id" required className={field} defaultValue="">
                <option value="" disabled>
                  Pilih kapal
                </option>
                {vessels.data?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.code}, {v.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {spec.priority && (
            <div>
              <label htmlFor="act-priority" className={label}>
                Prioritas baru
              </label>
              <select id="act-priority" name="priority_code" required className={field} defaultValue={c.priority_code ?? ''}>
                <option value="" disabled>
                  Pilih prioritas
                </option>
                {priorities.data?.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {spec.followUp && (
            <div>
              <label htmlFor="act-follow" className={label}>
                Keputusan tindak lanjut (wajib)
              </label>
              <input id="act-follow" name="follow_up" required maxLength={1000} className={field} />
            </div>
          )}
          {spec.reason && (
            <div>
              <label htmlFor="act-reason" className={label}>
                Alasan (wajib)
              </label>
              <textarea id="act-reason" name="reason" required maxLength={1000} rows={2} className={`${field} h-auto py-2`} />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(null)} className="h-9 rounded-md px-3 text-sm font-semibold text-muted">
              Batal
            </button>
            <button
              type="submit"
              disabled={act.isPending}
              className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60"
            >
              {spec.label}
            </button>
          </div>
        </form>
      )}
      {act.error ? <ErrorNotice error={act.error} /> : null}
    </div>
  )
}
