import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useCases, usePriorities, useRecordCall, useVessels } from './api'
import { STATUS_LABEL, elapsed } from './labels'
import { VesselSuggestion } from './VesselSuggestion'
import { uuid } from '../../lib/uuid'

const schema = z.object({
  callback_phone: z.string().trim().max(40, 'Maksimal 40 karakter'),
  reporter_name: z.string().trim().max(200, 'Maksimal 200 karakter'),
  channel: z.enum(['PHONE', 'RADIO']),
  vessel_id: z.string(),
  reported_at: z
    .string()
    // datetime-local has no offset, so the browser reads it as local time (server checks too).
    .refine((v) => !v || new Date(v).getTime() <= Date.now() + 120_000, 'Waktu tidak boleh di masa depan'),
  complaint: z.string().trim().min(1, 'Isi ringkasan laporan').max(2000, 'Maksimal 2000 karakter'),
  link: z.string(), // '' = new case, otherwise an active case id on the chosen vessel
  priority_code: z.string(),
})
type Form = z.infer<typeof schema>

const EMPTY: Form = { callback_phone: '', reporter_name: '', channel: 'PHONE', vessel_id: '', reported_at: '', complaint: '', link: '', priority_code: '' }

const field = 'block h-10 w-full rounded-md border border-line bg-white px-3 text-sm aria-invalid:border-danger'
const label = 'mb-1.5 block text-xs font-semibold text-ink-soft'
const hint = 'mt-1 text-xs text-muted'
const err = 'mt-1 text-xs text-danger'

/** Record an incoming phone/radio call (mockup Main.html). Entry time is set by the server. */
export function CallForm({ onSaved }: { onSaved: () => void }) {
  const { register, handleSubmit, reset, setValue, control, formState } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: EMPTY,
  })
  const { errors } = formState
  const [phone, vesselId, link] = useWatch({ control, name: ['callback_phone', 'vessel_id', 'link'] })
  const vessels = useVessels()
  const priorities = usePriorities()
  // Same query as the unfiltered queue, so the cache is shared; independent of the queue filter.
  const all = useCases('', '')
  const record = useRecordCall()
  const [saved, setSaved] = useState<string | null>(null)
  // Snapshot once per mount: this list is not a live timer, just "how long ago" at a glance.
  const [now] = useState(() => Date.now())
  // One key per filled form: a retry after a network error replays instead of duplicating.
  const [key, setKey] = useState(() => uuid())

  const active = vesselId
    ? all.rows.filter((c) => c.vessel?.id === vesselId && c.operational_status !== 'CLOSED')
    : []
  // A link chosen for another vessel no longer applies once the vessel changes.
  const linked = active.find((c) => c.id === link)

  const submit = (claim: boolean) =>
    handleSubmit(async (v) => {
      setSaved(null)
      const reported = v.reported_at ? new Date(v.reported_at).toISOString() : null
      try {
        const result = await record.mutateAsync({
          idempotencyKey: key,
          intake: {
            channel: v.channel,
            vessel_id: v.vessel_id || null,
            case_id: linked?.id ?? null,
            callback_phone: v.callback_phone || null,
            reporter_name: v.reporter_name || null,
            complaint: v.complaint,
            reported_at: reported,
            time_source: reported ? 'REPORTED' : null,
          },
          // Unknown vessel + plain save = report only; it waits in the queue until the vessel is known.
          newCase: linked || (!claim && !v.vessel_id) ? null : { vesselId: v.vessel_id || null, priority: v.priority_code || null },
          // Linking never takes over: only claim a linked case that still has no PIC.
          claim: claim && (!linked || linked.operational_status === 'AWAITING_PIC'),
        })
        setKey(uuid())
        reset(EMPTY)
        onSaved()
        setSaved(result ? `Tersimpan di ${result.case_no}, ${STATUS_LABEL[result.operational_status]}` : 'Laporan tersimpan di antrean')
      } catch {
        // Shown from record.error below; the key is kept so "Simpan" again replays, not duplicates.
      }
    })

  return (
    <form
      noValidate
      aria-labelledby="call-title"
      onSubmit={submit(false)}
      className="flex w-full max-w-2xl min-w-0 flex-col gap-4 rounded-lg border border-line-soft bg-white p-5 min-[1360px]:sticky min-[1360px]:top-6 min-[1360px]:w-88 min-[1360px]:shrink-0 2xl:w-104 min-[1920px]:w-120"
    >
      <div>
        <h2 id="call-title" className="text-lg font-semibold">
          Catat telepon masuk
        </h2>
        <p className={hint}>Waktu input dicatat otomatis oleh sistem saat disimpan.</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="callback_phone" className={label}>
            Nomor penelepon
          </label>
          <input id="callback_phone" type="tel" autoComplete="off" className={field} {...register('callback_phone')} />
        </div>
        <div>
          <label htmlFor="channel" className={label}>
            Kanal
          </label>
          <select id="channel" className={field} {...register('channel')}>
            <option value="PHONE">Telepon</option>
            <option value="RADIO">Radio</option>
          </select>
        </div>
      </div>

      <div>
        <VesselSuggestion phone={phone} selected={vesselId} onPick={(id) => setValue('vessel_id', id)} />
        <label htmlFor="vessel_id" className={label}>
          Kapal
        </label>
        <select id="vessel_id" className={field} aria-describedby="vessel-hint" {...register('vessel_id')}>
          <option value="">Belum diketahui</option>
          {vessels.data?.map((v) => (
            <option key={v.id} value={v.id}>
              {v.code}, {v.name}
            </option>
          ))}
        </select>
        <p id="vessel-hint" className={hint}>
          Pilih hanya bila sudah dikonfirmasi dengan pelapor. Wajib untuk mengambil kasus.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="reporter_name" className={label}>
            Nama pelapor
          </label>
          <input id="reporter_name" autoComplete="off" className={field} {...register('reporter_name')} />
        </div>
        <div>
          <label htmlFor="reported_at" className={label}>
            Waktu kejadian dilaporkan
          </label>
          <input
            id="reported_at"
            type="datetime-local"
            className={field}
            aria-invalid={!!errors.reported_at}
            aria-describedby="reported_at-hint reported_at-err"
            {...register('reported_at')}
          />
          {errors.reported_at && (
            <p id="reported_at-err" className={err}>
              {errors.reported_at.message}
            </p>
          )}
        </div>
      </div>
      <p id="reported_at-hint" className={`${hint} -mt-2`}>
        Kosongkan waktu bila sama dengan waktu sekarang.
      </p>

      <div>
        <label htmlFor="complaint" className={label}>
          Ringkasan laporan (wajib)
        </label>
        <textarea
          id="complaint"
          rows={3}
          aria-required="true"
          aria-invalid={!!errors.complaint}
          aria-describedby={errors.complaint ? 'complaint-err' : undefined}
          className={`${field} h-auto resize-y py-2.5`}
          {...register('complaint')}
        />
        {errors.complaint && (
          <p id="complaint-err" className={err}>
            {errors.complaint.message}
          </p>
        )}
      </div>

      {active.length > 0 && (
        <fieldset className="rounded-lg border border-line-soft p-3">
          <legend className="px-1 text-xs font-semibold text-ink-soft">
            Kasus aktif di {active[0].vessel ? active[0].vessel.code : 'kapal ini'}
          </legend>
          {active.map((c) => (
            <label key={c.id} className="mb-2 flex min-h-6 items-center gap-2 text-sm">
              <input type="radio" value={c.id} {...register('link')} />
              Tautkan ke {c.case_no} ({STATUS_LABEL[c.operational_status]}, dibuka {c.reported_at ? elapsed(c.reported_at, now) : '—'} lalu)
            </label>
          ))}
          <label className="flex min-h-6 items-center gap-2 text-sm">
            <input type="radio" value="" {...register('link')} /> Buat kasus baru
          </label>
        </fieldset>
      )}

      {!linked && vesselId && (
        <div>
          <label htmlFor="priority_code" className={label}>
            Prioritas awal
          </label>
          <select id="priority_code" className={field} {...register('priority_code')}>
            <option value="">Belum ditetapkan</option>
            {priorities.data?.map((p) => (
              <option key={p.code} value={p.code}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {record.error ? <ErrorNotice error={record.error} /> : null}
      <p role="status" className="text-sm font-medium text-prio-green empty:hidden">
        {saved}
      </p>

      <div className="flex flex-wrap justify-end gap-2.5">
        <button
          type="submit"
          disabled={record.isPending}
          className="h-11 rounded-md border border-line bg-white px-4 text-sm font-semibold hover:border-action disabled:opacity-60"
        >
          Simpan laporan
        </button>
        <button
          type="button"
          disabled={record.isPending || !vesselId}
          aria-describedby="vessel-hint"
          onClick={submit(true)}
          className="h-11 rounded-md bg-action px-4 text-sm font-semibold text-white hover:bg-action-hover disabled:opacity-60"
        >
          {record.isPending ? 'Menyimpan…' : 'Simpan dan ambil kasus'}
        </button>
      </div>
    </form>
  )
}
