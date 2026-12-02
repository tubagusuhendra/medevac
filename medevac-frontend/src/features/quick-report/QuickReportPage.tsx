import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ErrorNotice } from '../../components/ErrorNotice'
import { uuid } from '../../lib/uuid'
import { ResponsiveLayout } from '../../layouts/ResponsiveLayout'
import { useAuth } from '../auth/AuthProvider'
import { useVessels } from '../cases/api'
import { useSendQuickReport, type IncidentType } from './api'

const CONDITIONS = [
  { value: 'CRITICAL', label: 'Gawat', chip: 'border-crit-line bg-danger-bg text-danger font-semibold' },
  { value: 'NEEDS_DOCTOR', label: 'Butuh dokter', chip: 'border-need-line bg-prio-yellow-bg text-prio-yellow font-semibold' },
  { value: 'STABLE', label: 'Stabil', chip: '' },
] as const
const INCIDENTS: { value: IncidentType; label: string }[] = [
  { value: 'INJURY', label: 'Cedera' },
  { value: 'ILLNESS', label: 'Sakit' },
  { value: 'POISONING', label: 'Keracunan' },
  { value: 'OTHER', label: 'Lainnya' },
]

/** `datetime-local` value ("2026-12-01T21:52") for a Date, in the phone's local time. */
const localValue = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

const schema = z.object({
  condition: z.enum(['CRITICAL', 'NEEDS_DOCTOR', 'STABLE'], { error: 'Pilih kondisi pasien' }),
  incident_types: z.array(z.enum(['INJURY', 'ILLNESS', 'POISONING', 'OTHER'])),
  complaint: z.string().trim().min(1, 'Isi keluhan singkat').max(2000, 'Maksimal 2000 karakter'),
  patient_hint: z.string().trim().max(200, 'Maksimal 200 karakter'),
  incident_at: z
    .string()
    .min(1, 'Isi waktu kejadian')
    // datetime-local has no zone: the browser reads it as local time. The server checks again.
    .refine((v) => new Date(v).getTime() <= Date.now() + 120_000, 'Waktu kejadian tidak boleh di masa depan'),
  callback_phone: z.string().trim().max(40, 'Maksimal 40 karakter'),
})
type Form = z.infer<typeof schema>

const input = 'block h-11 w-full rounded-lg border border-line bg-white px-3 text-base text-ink aria-invalid:border-danger'
const lb = 'mb-1.5 block text-sm font-semibold text-ink-soft'
const hint = 'mt-1 text-xs text-muted'
const err = 'mt-1 text-sm text-danger'
const chip = 'flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-line bg-white px-3.5 text-sm text-ink has-[:checked]:border-action has-[:checked]:font-semibold has-[:checked]:text-action-hover has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action'

const blank = (): Form => ({
  condition: undefined as unknown as Form['condition'], // no default: the Site Medic must choose
  incident_types: [],
  complaint: '',
  patient_hint: '',
  incident_at: localValue(new Date()),
  callback_phone: '',
})

/**
 * Layar 2, Lapor Cepat (docs/mockup-medsa/LaporCepat.html is the phone view). On a phone it is drawn
 * as in the mockup; in a browser it is the same form inside the normal desktop page. Alarm Center
 * opens the case from the report.
 */
export function QuickReportPage() {
  const { session } = useAuth()
  const send = useSendQuickReport()
  const [sent, setSent] = useState<{ at: Date } | null>(null)
  // One key per filled form: after a failure the same key is sent again, so a retry cannot duplicate.
  const [key, setKey] = useState(uuid)
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: blank() })

  const submit = handleSubmit(async (v) => {
    try {
      await send.mutateAsync({
        key,
        body: {
          channel: 'QUICK_REPORT',
          condition: v.condition,
          incident_types: v.incident_types,
          complaint: v.complaint,
          patient_hint: v.patient_hint || null,
          callback_phone: v.callback_phone || null,
          incident_at: new Date(v.incident_at).toISOString(),
        },
      })
      setSent({ at: new Date() })
    } catch {
      // Shown below from send.error; the key is kept so pressing the button again replays.
    }
  })

  const again = () => {
    setSent(null)
    setKey(uuid())
    send.reset()
    reset(blank())
  }

  // Mockup header: "VSL-003 · [Nama kapal]". The session only carries the name, so the code comes
  // from the vessel list (a Site Medic's scope is one vessel); until it loads the name is shown.
  const vessels = useVessels()
  const mine = vessels.data?.find((v) => v.id === session?.context?.vessel_id)
  const vessel = mine ? `${mine.code} · ${mine.name}` : (session?.context?.vessel_name ?? undefined)

  if (sent) {
    return (
      <ResponsiveLayout title="Lapor Cepat" subtitle={vessel} actions={<button type="button" onClick={again} className="h-13 w-full rounded-lg bg-action text-base font-bold text-white hover:bg-action-hover">Buat laporan baru</button>}>
        <div role="status" className="m-5 rounded-lg border border-prio-green/30 bg-prio-green-bg p-4 text-prio-green">
          <p className="text-base font-bold">Laporan terkirim ke Alarm Center</p>
          <p className="mt-1 text-sm">Dikirim pukul {sent.at.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}. Alarm Center akan membuka kasus dan menghubungi nomor Anda bila perlu.</p>
        </div>
      </ResponsiveLayout>
    )
  }

  return (
    <ResponsiveLayout
      title="Lapor Cepat"
      subtitle={vessel}
      actions={
        <>
          <button
            type="submit"
            form="lapor-cepat"
            disabled={send.isPending}
            className="h-13 w-full rounded-lg bg-action text-base font-bold text-white hover:bg-action-hover disabled:opacity-60"
          >
            {send.isPending ? 'Mengirim…' : 'Kirim ke Alarm Center'}
          </button>
          <p className="mt-2 text-center text-xs text-muted">Posisi kapal dicatat oleh Alarm Center saat kasus dibuka.</p>
        </>
      }
    >
      <form id="lapor-cepat" noValidate onSubmit={submit} className="flex flex-col gap-5 p-5">
        <p className="rounded-lg border border-notice-line bg-notice-bg px-3 py-2.5 text-sm text-prio-yellow">
          Kirim laporan singkat dulu. Assessment dan vital bisa dilengkapi setelah kasus dibuka.
        </p>

        <fieldset aria-describedby={errors.condition ? 'condition-err' : undefined}>
          <legend className={lb}>Kondisi pasien</legend>
          <div className="flex flex-wrap gap-2">
            {CONDITIONS.map((c) => (
              <label key={c.value} className={`${chip} ${c.chip}`}>
                <input type="radio" value={c.value} className="size-4" {...register('condition')} />
                {c.label}
              </label>
            ))}
          </div>
          {errors.condition && (
            <p id="condition-err" className={err}>
              {errors.condition.message}
            </p>
          )}
        </fieldset>

        <fieldset>
          <legend className={lb}>Jenis kejadian</legend>
          <div className="flex flex-wrap gap-2">
            {INCIDENTS.map((i) => (
              <label key={i.value} className={chip}>
                <input type="checkbox" value={i.value} className="size-4" {...register('incident_types')} />
                {i.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="complaint" className={lb}>
            Keluhan singkat
          </label>
          <textarea
            id="complaint"
            rows={4}
            aria-required="true"
            aria-invalid={!!errors.complaint}
            aria-describedby={errors.complaint ? 'complaint-err' : undefined}
            className={`${input} h-auto resize-none py-2.5`}
            {...register('complaint')}
          />
          {errors.complaint && (
            <p id="complaint-err" className={err}>
              {errors.complaint.message}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="patient_hint" className={lb}>
            Pasien (bila sudah tahu)
          </label>
          <input id="patient_hint" autoComplete="off" placeholder="Nama atau nomor kru, boleh dikosongkan" className={input} {...register('patient_hint')} />
        </div>

        <div>
          <label htmlFor="incident_at" className={lb}>
            Waktu kejadian
          </label>
          <input
            id="incident_at"
            type="datetime-local"
            aria-invalid={!!errors.incident_at}
            aria-describedby={`incident_at-hint${errors.incident_at ? ' incident_at-err' : ''}`}
            className={input}
            {...register('incident_at')}
          />
          <p id="incident_at-hint" className={hint}>
            Waktu kirim dicatat terpisah oleh sistem. Bila tidak ada sinyal, laporan belum terkirim; kirim ulang setelah terhubung.
          </p>
          {errors.incident_at && (
            <p id="incident_at-err" className={err}>
              {errors.incident_at.message}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="callback_phone" className={lb}>
            Nomor yang bisa dihubungi balik
          </label>
          <input id="callback_phone" type="tel" autoComplete="tel" className={input} {...register('callback_phone')} />
        </div>

        <div aria-live="polite">{send.error ? <ErrorNotice error={send.error} /> : null}</div>
      </form>
    </ResponsiveLayout>
  )
}
