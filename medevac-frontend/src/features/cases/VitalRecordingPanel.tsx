import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { confirm } from '../../lib/confirm'
import { pushToast } from '../../lib/toast'
import { useAuth } from '../auth/AuthProvider'
import { formatTime } from './labels'

type Panel = components['schemas']['VitalPanelOut']
type Recording = components['schemas']['RecordingOut']

const POLL_MS = 7_000 // status, countdown and points change while the recording runs
const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg border px-4 text-sm font-semibold disabled:opacity-50'
const btnPrimary = `${btn} border-primary bg-primary text-white hover:bg-primary-hover`
const btnGhost = `${btn} border-input-line bg-white text-text hover:border-primary`
const STATUS: Record<Recording['status'], string> = { RUNNING: 'Berjalan', COMPLETED: 'Selesai', STOPPED: 'Dihentikan' }
const STATUS_CLS: Record<Recording['status'], string> = {
  RUNNING: 'bg-green-bg text-green-text',
  COMPLETED: 'bg-slate-bg text-slate-text',
  STOPPED: 'bg-amber-bg text-amber-text',
}
const ROLE: Record<Recording['started_role'], string> = { DOCTOR: 'Dokter', ALARM_CENTER: 'Alarm Center' }

const key = (caseId: string) => ['cases', 'vital-panel', caseId] as const

export function useVitalPanel(caseId: string) {
  return useQuery({
    queryKey: key(caseId),
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/vital-panel', { params: { path: { case_id: caseId } } })),
    refetchInterval: POLL_MS,
  })
}

/** Ticks every second while `active`, so the countdown moves between polls. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

const minutesLeft = (r: Recording, now: number) => Math.max(0, Math.ceil((Date.parse(r.planned_end_at) - now) / 60_000))

/**
 * Who sees the record buttons (the API decides; this only hides what would be refused):
 * Alarm Center any time (decision 9 Dec: the history exists before the doctor accepts), a doctor only
 * after accepting. `doctorStatus` = the case's active assignment status for this doctor.
 */
function canRecord(role: string | undefined, doctorStatus: string | null | undefined): boolean {
  if (role === 'ALARM_CENTER') return true
  return role === 'DOCTOR' && (doctorStatus === 'ACCEPTED' || doctorStatus === 'IN_CONSULTATION')
}

function StartForm({ caseId, panel }: { caseId: string; panel: Panel }) {
  const qc = useQueryClient()
  const id = useId()
  const { min_minutes: lo, max_minutes: hi, interval_seconds: every, quick_options: quick } = panel.config
  const [minutes, setMinutes] = useState('')
  const [note, setNote] = useState('')
  const start = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/v1/cases/{case_id}/vital-recordings', {
          params: { path: { case_id: caseId } },
          body: { duration_minutes: Number(minutes), note: note.trim() || null },
        }),
      ),
    onSuccess: (r) => {
      pushToast(`Perekaman ${r.duration_minutes} menit dimulai.`)
      setMinutes('')
      setNote('')
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['cases'] }),
  })
  const n = Number(minutes)
  const valid = Number.isInteger(n) && n >= lo && n <= hi
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) start.mutate()
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">Durasi (menit)</legend>
        <div className="flex flex-wrap items-center gap-2">
          {quick.map((q) => (
            <button key={q} type="button" aria-pressed={n === q} onClick={() => setMinutes(String(q))} className={`h-10 min-w-12 rounded-lg border px-3 text-sm font-semibold ${n === q ? 'border-primary bg-chip text-primary' : 'border-input-line bg-white'}`}>
              {q}
            </button>
          ))}
          <label htmlFor={`${id}-min`} className="sr-only">
            Durasi bebas (menit)
          </label>
          <input
            id={`${id}-min`}
            type="number"
            inputMode="numeric"
            min={lo}
            max={hi}
            placeholder={`${lo}–${hi}`}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            aria-describedby={`${id}-hint`}
            className="h-10 w-28 rounded-lg border border-input-line px-3 text-sm"
          />
        </div>
        <p id={`${id}-hint`} className="text-xs text-label">
          {lo}–{hi} menit. Direkam tiap {every >= 60 ? `${every / 60} menit` : `${every} detik`}.
        </p>
      </fieldset>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold">Catatan (opsional)</span>
        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className="h-10 rounded-lg border border-input-line px-3" />
      </label>
      <div>
        <button type="submit" disabled={!valid || start.isPending} className={btnPrimary}>
          Mulai rekam
        </button>
      </div>
      <ErrorNotice error={start.error} />
    </form>
  )
}

function StopForm({ recording, onDone }: { recording: Recording; onDone: () => void }) {
  const qc = useQueryClient()
  const id = useId()
  const [reason, setReason] = useState('')
  const stop = useMutation({
    mutationFn: () => unwrap(api.POST('/v1/vital-recordings/{recording_id}/stop', { params: { path: { recording_id: recording.id } }, body: { reason: reason.trim() } })),
    onSuccess: () => {
      pushToast('Perekaman dihentikan.')
      onDone()
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['cases'] }),
  })
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (reason.trim()) stop.mutate()
      }}
    >
      <label htmlFor={`${id}-reason`} className="text-sm font-semibold">
        Alasan menghentikan (wajib)
      </label>
      <input id={`${id}-reason`} autoFocus required value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className="h-10 rounded-lg border border-input-line px-3 text-sm" />
      <div className="flex gap-2">
        <button type="submit" disabled={!reason.trim() || stop.isPending} className={`${btn} border-red-text bg-white text-red-text`}>
          Hentikan perekaman
        </button>
        <button type="button" onClick={onDone} className={btnGhost}>
          Batal
        </button>
      </div>
      <ErrorNotice error={stop.error} />
    </form>
  )
}

function RecordingRow({ r }: { r: Recording }) {
  return (
    <li className="rounded-lg border border-soft-line p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 text-xs font-semibold ${STATUS_CLS[r.status]}`}>{STATUS[r.status]}</span>
        <span>
          {formatTime(r.started_at)} → {formatTime(r.ended_at ?? r.planned_end_at)}
        </span>
        <span className="text-label">· {r.duration_minutes} menit</span>
      </div>
      <p className="text-xs text-label">
        {r.points_recorded} titik · {r.gap_intervals} celah · oleh {r.starter.full_name} ({ROLE[r.started_role]})
        {r.stop_reason && ` · dihentikan${r.stopper ? ` oleh ${r.stopper.full_name}` : ''}: ${r.stop_reason}`}
      </p>
    </li>
  )
}

/**
 * Perekaman vital (docs/specs/VITAL_RECORDING.md, Detail Kasus panel). Everyone with access sees the
 * status; Alarm Center and an accepted doctor see Mulai rekam / Hentikan. Site Medic confirms the
 * monitor on its own screen (MonitorSessionCard).
 */
export function VitalRecordingPanel({ caseId, doctorStatus, closed }: { caseId: string; doctorStatus?: string | null; closed: boolean }) {
  const { session } = useAuth()
  const role = session?.context?.role_code
  const q = useVitalPanel(caseId)
  const panel = q.data
  const running = panel?.recordings.find((r) => r.status === 'RUNNING')
  const now = useNow(running != null)
  const [stopping, setStopping] = useState(false)
  const recorder = canRecord(role, doctorStatus) && !closed
  const past = panel?.recordings.filter((r) => r !== running) ?? []

  return (
    <section className={card} aria-labelledby="vr-title">
      <h3 id="vr-title" className="mb-3 font-semibold">
        Perekaman vital
      </h3>
      <ErrorNotice error={q.error} />
      {!panel ? (
        q.isPending && <p className="text-sm text-label">Memuat…</p>
      ) : (
        <div className="flex flex-col gap-4">
          {!panel.session ? (
            <p role="note" className="rounded-lg bg-amber-bg px-3 py-2 text-sm text-amber-text">
              Monitor belum dikonfirmasi Site Medic. Perekaman bisa dimulai setelah Site Medic mengonfirmasi monitor terpasang pada pasien.
            </p>
          ) : (
            <p className="text-sm">
              Monitor <b>{panel.session.device.external_id}</b> ({panel.session.device.vendor} {panel.session.device.model}) terpasang sejak {formatTime(panel.session.started_at)}, dikonfirmasi {panel.session.confirmer.full_name}.
            </p>
          )}

          {running ? (
            <div className="rounded-lg border border-green-text/30 bg-green-bg/40 p-3">
              <p className="text-sm font-semibold text-green-text" role="status">
                Sedang merekam · sisa {minutesLeft(running, now)} menit
              </p>
              <p className="text-xs text-label">
                Mulai {formatTime(running.started_at)} oleh {running.starter.full_name} ({ROLE[running.started_role]}) · selesai {formatTime(running.planned_end_at)} · {running.points_recorded} titik · {running.gap_intervals} celah
              </p>
              <progress
                className="mt-2 h-2 w-full accent-primary"
                aria-label="Progres perekaman"
                max={running.duration_minutes * 60_000}
                value={Math.min(running.duration_minutes * 60_000, now - Date.parse(running.started_at))}
              />
              {recorder && (
                <div className="mt-3">
                  {stopping ? (
                    <StopForm recording={running} onDone={() => setStopping(false)} />
                  ) : (
                    <button type="button" onClick={() => setStopping(true)} className={`${btn} border-red-text bg-white text-red-text`}>
                      Hentikan
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            recorder && panel.session && <StartForm caseId={caseId} panel={panel} />
          )}
          {!recorder && role === 'DOCTOR' && !closed && (
            <p className="text-xs text-label">Terima penugasan untuk dapat memulai atau menghentikan perekaman.</p>
          )}

          {past.length > 0 && (
            <div>
              <h4 className="mb-2 text-sm font-semibold">Riwayat perekaman</h4>
              <ul className="flex flex-col gap-2">
                {past.map((r) => (
                  <RecordingRow key={r.id} r={r} />
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * Site Medic: confirm "monitor X is on this patient" and end the session (VR-01, VR-08). Banner while a
 * recording runs, so the monitor is not removed.
 */
export function MonitorSessionCard({ caseId, disabled }: { caseId: string; disabled: boolean }) {
  const qc = useQueryClient()
  const id = useId()
  const q = useVitalPanel(caseId)
  const panel = q.data
  const running = panel?.recordings.find((r) => r.status === 'RUNNING')
  const now = useNow(running != null)
  const [device, setDevice] = useState('')
  const done = () => qc.invalidateQueries({ queryKey: ['cases'] })
  const startSession = useMutation({
    mutationFn: (deviceId: string) => unwrap(api.POST('/v1/cases/{case_id}/monitor-sessions', { params: { path: { case_id: caseId } }, body: { device_id: deviceId } })),
    onSuccess: () => pushToast('Monitor dikonfirmasi terpasang.'),
    onSettled: done,
  })
  const endSession = useMutation({
    mutationFn: (sessionId: string) => unwrap(api.POST('/v1/monitor-sessions/{session_id}/end', { params: { path: { session_id: sessionId } }, body: {} })),
    onSuccess: () => pushToast('Sesi monitor diakhiri.'),
    onSettled: done,
  })
  const monitors = panel?.monitors ?? []
  const chosen = device || (monitors.length === 1 ? monitors[0].id : '')

  async function end(sessionId: string) {
    const ok = await confirm({
      title: 'Akhiri sesi monitor?',
      message: running ? 'Perekaman vital yang sedang berjalan ikut berhenti.' : 'Monitor dianggap sudah dilepas dari pasien.',
      confirmLabel: 'Akhiri sesi',
      danger: running != null,
    })
    if (ok) endSession.mutate(sessionId)
  }

  return (
    <section className={card} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="mb-3 font-semibold">
        Patient monitor
      </h3>
      <ErrorNotice error={q.error ?? startSession.error ?? endSession.error} />
      {running && (
        <p role="status" className="mb-3 rounded-lg bg-amber-bg px-3 py-2 text-sm font-semibold text-amber-text">
          Perekaman vital berjalan · sisa {minutesLeft(running, now)} menit · jangan lepas monitor
        </p>
      )}
      {!panel ? (
        q.isPending && <p className="text-sm text-label">Memuat…</p>
      ) : panel.session ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Monitor <b>{panel.session.device.external_id}</b> terpasang sejak {formatTime(panel.session.started_at)}.
          </p>
          {!disabled && (
            <div>
              <button type="button" onClick={() => void end(panel.session!.id)} disabled={endSession.isPending} className={btnGhost}>
                Akhiri sesi monitor
              </button>
            </div>
          )}
        </div>
      ) : monitors.length === 0 ? (
        <p className="text-sm text-label">Belum ada monitor pasien terpasang di kapal ini (Admin: Integrasi perangkat).</p>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (chosen) startSession.mutate(chosen)
          }}
        >
          <label htmlFor={`${id}-dev`} className="text-sm font-semibold">
            Monitor
          </label>
          <select id={`${id}-dev`} value={chosen} disabled={disabled} onChange={(e) => setDevice(e.target.value)} className="h-10 rounded-lg border border-input-line px-3 text-sm">
            <option value="">Pilih monitor…</option>
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.external_id} ({m.vendor} {m.model})
              </option>
            ))}
          </select>
          <div>
            <button type="submit" disabled={disabled || !chosen || startSession.isPending} className={btnPrimary}>
              Konfirmasi monitor terpasang pada pasien
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
