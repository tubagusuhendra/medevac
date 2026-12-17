import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { confirm } from '../../lib/confirm'
import { pushToast } from '../../lib/toast'
import { useAuth } from '../auth/AuthProvider'
import { formatTime } from './labels'
import { useVitalsStream } from './useVitalsStream'

type Panel = components['schemas']['VitalPanelOut']
type Recording = components['schemas']['RecordingOut']
type Monitor = components['schemas']['PanelMonitorOut']

const caseLabel = (m: Monitor) => (m.active_case_no ? `kasus ${m.active_case_no}` : 'kasus lain')
const POLL_MS = 7_000 // status, countdown and points change while the recording runs
const LIVE_POLL_MS = 60_000 // while the SSE stream is up
const card = 'rounded-[14px] border border-card-line bg-white p-4'
const btn = 'h-10 rounded-lg border px-4 text-sm font-semibold disabled:opacity-50'
const btnPrimary = `${btn} border-primary bg-primary text-white hover:bg-primary-hover`
const btnGhost = `${btn} border-input-line bg-white text-text hover:border-primary`
const ROLE: Record<Recording['started_role'], string> = { DOCTOR: 'Dokter', ALARM_CENTER: 'Alarm Center' }

const key = (caseId: string) => ['cases', 'vital-panel', caseId] as const

export function useVitalPanel(caseId: string) {
  const live = useVitalsStream(caseId)
  return useQuery({
    queryKey: key(caseId),
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/vital-panel', { params: { path: { case_id: caseId } } })),
    // SSE refetches on change; the slow poll only moves the countdown and catches a missed event.
    refetchInterval: live ? LIVE_POLL_MS : POLL_MS,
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
        <legend className="mb-1 text-sm font-semibold">Durasi</legend>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex overflow-hidden rounded-lg border border-input-line">
            {quick.map((q) => (
              <button
                key={q}
                type="button"
                aria-pressed={n === q}
                onClick={() => setMinutes(String(q))}
                className={`h-10 min-w-12 border-l border-input-line px-3 text-sm font-semibold tabular-nums first:border-l-0 ${n === q ? 'bg-primary text-white' : 'bg-white text-text hover:bg-chip/50'}`}
              >
                {q}
              </button>
            ))}
          </div>
          <label htmlFor={`${id}-min`} className="sr-only">
            Durasi bebas (menit)
          </label>
          <span className="flex items-center gap-2 text-sm text-label">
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
              className="h-10 w-24 rounded-lg border border-input-line px-3 text-sm tabular-nums text-text"
            />
            menit
          </span>
        </div>
        <p id={`${id}-hint`} className="text-xs text-label">
          {lo}–{hi} menit. Direkam tiap {every >= 60 ? `${every / 60} menit` : `${every} detik`}.
        </p>
      </fieldset>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          <span className="font-semibold">Catatan (opsional)</span>
          <input
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Misalnya: pantau setelah pemberian obat"
            className="h-10 rounded-lg border border-input-line px-3"
          />
        </label>
        <button type="submit" disabled={!valid || start.isPending} className={`${btnPrimary} shrink-0`}>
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

/**
 * Perekaman vital (docs/specs/VITAL_RECORDING.md, Detail Kasus panel). Everyone with access sees the
 * status; Alarm Center and an accepted doctor see Mulai rekam / Hentikan. Alarm Center picks or moves
 * the monitor right here (MonitorSection); Site Medic does it in MonitorSessionCard. Callers skip it
 * on a closed case (nothing left to start, stop or confirm).
 */
export function VitalRecordingPanel({ caseId, doctorStatus }: { caseId: string; doctorStatus?: string | null }) {
  const { session } = useAuth()
  const role = session?.context?.role_code
  const q = useVitalPanel(caseId)
  const panel = q.data
  const running = panel?.recordings.find((r) => r.status === 'RUNNING')
  const now = useNow(running != null)
  const [stopping, setStopping] = useState(false)
  const recorder = canRecord(role, doctorStatus)
  const last = panel?.recordings.find((r) => r.status !== 'RUNNING') // newest first (API)
  const state = !panel ? null : running ? STATE.running : panel.session ? STATE.ready : STATE.idle

  return (
    <section className={card} aria-labelledby="vr-title">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 id="vr-title" className="font-semibold">
          Perekaman vital
        </h3>
        {state && <span className={`rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${state.cls}`}>{state.label}</span>}
      </div>
      <ErrorNotice error={q.error} />
      {!panel ? (
        q.isPending && <p className="text-sm text-label">Memuat…</p>
      ) : (
        <div className="flex flex-col gap-4">
          {canConfirm(role) ? <MonitorSection caseId={caseId} panel={panel} disabled={false} /> : <SessionLine panel={panel} />}

          {running ? (
            <div className="border-t border-soft-line pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p role="status" className="text-sm text-label">
                  <span className="text-3xl font-semibold text-text tabular-nums">{minutesLeft(running, now)}</span> menit lagi
                  <span className="sr-only">, sedang merekam</span>
                </p>
                <p className="text-sm text-label">Selesai {formatTime(running.planned_end_at)}</p>
              </div>
              <progress
                className="mt-2 h-2 w-full appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-soft-line [&::-webkit-progress-value]:bg-primary"
                aria-label="Progres perekaman"
                max={running.duration_minutes * 60_000}
                value={Math.min(running.duration_minutes * 60_000, now - Date.parse(running.started_at))}
              />
              <p className="mt-2 text-xs text-label">
                Dimulai {formatTime(running.started_at)} oleh {running.starter.full_name} ({ROLE[running.started_role]}). {running.points_recorded} titik terekam, {running.gap_intervals} celah.
              </p>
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
            recorder &&
            panel.session && (
              <div className="border-t border-soft-line pt-4">
                <StartForm caseId={caseId} panel={panel} />
              </div>
            )
          )}
          {last && <LastRecording r={last} />}
          {!recorder && role === 'DOCTOR' && <p className="text-xs text-label">Terima penugasan untuk dapat memulai atau menghentikan perekaman.</p>}
        </div>
      )}
    </section>
  )
}

const STATE = {
  running: { label: 'Merekam', cls: 'bg-green-bg text-green-text' },
  ready: { label: 'Siap merekam', cls: 'bg-chip text-primary' },
  idle: { label: 'Belum ada monitor', cls: 'bg-slate-bg text-slate-text' },
}

/** Spec "Selesai atau dihentikan": the newest finished recording, one line. */
function LastRecording({ r }: { r: Recording }) {
  const stopped = r.status === 'STOPPED'
  return (
    <p className="border-t border-soft-line pt-3 text-xs text-label">
      <span className="font-semibold text-body">{stopped ? 'Terakhir dihentikan' : 'Terakhir selesai'}</span> {formatTime(r.started_at)} sampai {formatTime(r.ended_at ?? r.planned_end_at)} (rencana{' '}
      {r.duration_minutes} menit), {r.points_recorded} titik, {r.gap_intervals} celah. Dimulai {r.starter.full_name}
      {stopped && r.stopper ? `, dihentikan ${r.stopper.full_name}${r.stop_reason ? `: ${r.stop_reason}` : ''}` : ''}.
    </p>
  )
}

/** Who may put a monitor on the patient (API: SITE_MEDIC, ALARM_CENTER). */
const canConfirm = (role: string | undefined) => role === 'ALARM_CENTER' || role === 'SITE_MEDIC'

/** Read-only status for roles that cannot confirm a monitor. */
function SessionLine({ panel }: { panel: Panel }) {
  const s = panel.session
  if (!s) return <p className="text-sm text-label">Belum ada monitor terpasang pada pasien ini. Perekaman bisa dimulai setelah monitor dikonfirmasi.</p>
  return (
    <p className="text-sm">
      Monitor <b>{s.device.external_id}</b> ({s.device.vendor} {s.device.model}) terpasang sejak {formatTime(s.started_at)}, dikonfirmasi {s.confirmer.full_name}.
    </p>
  )
}

/**
 * Put a monitor on this patient, move it here, or take it off (VR-01, VR-08). Alarm Center and Site
 * Medic choose freely: a monitor still on another case is listed with that case, and confirming it here
 * makes the API end the session there (no need to open that case first). A dialog only when that
 * stops a recording. No banners: each monitor's state sits on its own row.
 */
function MonitorSection({ caseId, panel, disabled }: { caseId: string; panel: Panel; disabled: boolean }) {
  const qc = useQueryClient()
  const id = useId()
  const [picked, setPicked] = useState('')
  const done = () => qc.invalidateQueries({ queryKey: ['cases'] })
  const put = useMutation({
    mutationFn: (deviceId: string) => unwrap(api.POST('/v1/cases/{case_id}/monitor-sessions', { params: { path: { case_id: caseId } }, body: { device_id: deviceId } })),
    onSuccess: (s) => {
      pushToast(`Monitor ${s.device.external_id} terpasang pada pasien ini.`)
      setPicked('')
    },
    onSettled: done,
  })
  const takeOff = useMutation({
    mutationFn: (sessionId: string) => unwrap(api.POST('/v1/monitor-sessions/{session_id}/end', { params: { path: { session_id: sessionId } }, body: {} })),
    onSuccess: () => pushToast('Monitor dilepas dari pasien ini.'),
    onSettled: done,
  })
  const session = panel.session
  const recordingHere = panel.recordings.some((r) => r.status === 'RUNNING')
  const others = panel.monitors.filter((m) => m.id !== session?.device.id)
  const chosen = panel.monitors.find((m) => m.id === (picked || (others.length === 1 ? others[0].id : '')))
  const moving = chosen?.in_use === true

  async function submit() {
    if (!chosen) return
    const ok =
      !chosen.recording_running ||
      (await confirm({
        title: 'Perekaman sedang berlangsung',
        message: `Monitor ${chosen.external_id} sedang merekam di ${caseLabel(chosen)}. Yakin pindahkan ke pasien ini? Perekaman di sana dihentikan.`,
        confirmLabel: 'Ya, pindahkan',
        danger: true,
      }))
    if (ok) put.mutate(chosen.id)
  }

  async function remove(sessionId: string) {
    const ok = await confirm({
      title: 'Lepas monitor dari pasien ini?',
      message: recordingHere ? 'Perekaman vital yang sedang berjalan ikut berhenti.' : 'Data monitor tidak lagi masuk ke kasus ini.',
      confirmLabel: 'Lepas monitor',
      danger: recordingHere,
    })
    if (ok) takeOff.mutate(sessionId)
  }

  if (panel.monitors.length === 0 && !session) {
    return <p className="text-sm text-label">Belum ada monitor pasien di kapal ini. Admin menambahkannya di Integrasi perangkat.</p>
  }
  return (
    <div className="flex flex-col gap-3">
      {session && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-soft-line px-3 py-2.5">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-ok-dot" />
          <div className="min-w-0 flex-1 text-sm">
            <p>
              <b>{session.device.external_id}</b> terpasang pada pasien ini
            </p>
            <p className="text-xs text-label">
              Sejak {formatTime(session.started_at)}, dikonfirmasi {session.confirmer.full_name}
            </p>
          </div>
          {!disabled && (
            <button type="button" onClick={() => void remove(session.id)} disabled={takeOff.isPending} className={`${btnGhost} h-9 shrink-0`}>
              Lepas monitor
            </button>
          )}
        </div>
      )}
      {!disabled && others.length > 0 && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-semibold">{session ? 'Ganti dengan monitor lain' : 'Pilih monitor yang terpasang pada pasien'}</legend>
            {others.map((m) => (
              <label key={m.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-sm ${chosen?.id === m.id ? 'border-primary bg-chip/40' : 'border-soft-line'}`}>
                <input type="radio" name={`${id}-dev`} value={m.id} checked={chosen?.id === m.id} onChange={() => setPicked(m.id)} className="accent-primary" />
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
                  <span className="break-words">
                    <b>{m.external_id}</b> <span className="text-label">{m.vendor} {m.model}</span>
                  </span>
                  <span className={`text-xs ${m.in_use ? 'font-semibold text-amber-text' : 'text-label'}`}>
                    {m.in_use ? `Dipakai ${m.active_case_no ?? 'kasus lain'}${m.recording_running ? ' · sedang merekam' : ''}` : 'Tersedia'}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          {moving && <p className="text-xs text-label">Sesi di {caseLabel(chosen)} diakhiri otomatis saat monitor dipindahkan.</p>}
          <div>
            <button type="submit" disabled={!chosen || put.isPending} className={btnPrimary}>
              {moving ? 'Pindahkan ke pasien ini' : 'Pasang pada pasien ini'}
            </button>
          </div>
        </form>
      )}
      <ErrorNotice error={put.error ?? takeOff.error} />
    </div>
  )
}

/** Site Medic card: the same monitor section, plus "do not remove" while a recording runs here. */
export function MonitorSessionCard({ caseId, disabled }: { caseId: string; disabled: boolean }) {
  const id = useId()
  const q = useVitalPanel(caseId)
  const panel = q.data
  const running = panel?.recordings.find((r) => r.status === 'RUNNING')
  const now = useNow(running != null)
  return (
    <section className={card} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="mb-3 font-semibold">
        Patient monitor
      </h3>
      <ErrorNotice error={q.error} />
      {running && (
        <p role="status" className="mb-3 text-sm font-semibold text-amber-text">
          Perekaman vital berjalan, sisa {minutesLeft(running, now)} menit. Jangan lepas monitor.
        </p>
      )}
      {panel ? <MonitorSection caseId={caseId} panel={panel} disabled={disabled} /> : q.isPending && <p className="text-sm text-label">Memuat…</p>}
    </section>
  )
}

// ---------------------------------------------------------------- live monitor data (GATEWAY_CONTEC.md "Tampilan … di Assessment")

type Feed = components['schemas']['MonitorFeedPanelOut']
type FeedValue = components['schemas']['LatestValueOut']

const FEED_POLL_MS = 7_000 // spec: polling 5–10 s when SSE is down
const MEASURE: Record<string, string> = { HR: 'Nadi', SPO2: 'SpO₂', BP_SYS: 'TD sistolik', BP_DIA: 'TD diastolik', RR: 'Laju napas', TEMP: 'Suhu', PAIN: 'Nyeri' }
const UNIT: Record<string, string> = { '/min': 'x/mnt', Cel: '°C' }

export function useMonitorFeed(caseId: string) {
  const live = useVitalsStream(caseId)
  return useQuery({
    queryKey: ['cases', 'monitor-feed', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/monitor-feed', { params: { path: { case_id: caseId } } })),
    refetchInterval: live ? LIVE_POLL_MS : FEED_POLL_MS, // stale state ("Data lama") needs a clock tick too
  })
}

/** "1 menit lalu"; the measured time itself is always shown next to it (spec display rule). */
export function age(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return `${s} detik lalu`
  if (s < 3600) return `${Math.floor(s / 60)} menit lalu`
  return `${Math.floor(s / 3600)} jam lalu`
}

function ValuesTable({ values, now, preview, caption }: { values: FeedValue[]; now: number; preview: boolean; caption: string }) {
  return (
    <table className={`w-full border-collapse text-sm ${preview ? 'text-label' : ''}`}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="text-left">
          {['Parameter', 'Nilai', 'Waktu ukur'].map((h) => (
            <th key={h} scope="col" className="label-caps py-1.5 pr-3 whitespace-nowrap">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {values.map((v) => (
          <tr key={v.measure_code} className="border-t border-soft-line align-top">
            <td className="py-1.5 pr-3">{MEASURE[v.measure_code] ?? v.measure_code}</td>
            <td className="py-1.5 pr-3 font-semibold whitespace-nowrap tabular-nums">
              {v.value} {v.unit ? (UNIT[v.unit] ?? v.unit) : ''}
            </td>
            <td className="py-1.5">
              <span className="whitespace-nowrap">{formatTime(v.measured_at)}</span> <span className="text-xs whitespace-nowrap text-label">{age(v.measured_at, now)}</span>
              {v.saved ? (
                <span className="mt-1 block w-fit rounded-full bg-green-bg px-2 py-0.5 text-xs font-semibold text-green-text" title={`Disimpan ${formatTime(v.saved.entered_at)} oleh ${v.saved.entered_by_name}`}>
                  Tersimpan
                </span>
              ) : (
                preview && <span className="mt-1 block text-xs">Belum masuk rekam medis</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
      {lastSaved(values) && (
        <tfoot>
          <tr>
            <td colSpan={3} className="pt-2 text-xs text-label">
              Terakhir disimpan ke assessment {formatTime(lastSaved(values)!.entered_at)} oleh {lastSaved(values)!.entered_by_name}
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  )
}

const lastSaved = (values: FeedValue[]) =>
  values.map((v) => v.saved).reduce<FeedValue['saved']>((a, b) => (b && (!a || b.entered_at > a.entered_at) ? b : a), null)

function SaveToAssessment({ caseId, sessionId, since, values }: { caseId: string; sessionId: string; since: string; values: FeedValue[] }) {
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: () => unwrap(api.POST('/v1/cases/{case_id}/import-monitor', { params: { path: { case_id: caseId } }, body: { monitor_session_id: sessionId, mode: 'LATEST_PER_MEASURE' } })),
    onSuccess: (r) =>
      pushToast(r.observations_created ? `${r.observations_created} vital disimpan ke assessment.` : 'Tidak ada nilai baru; semua sudah tersimpan.'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['cases'] }),
  })
  // Values measured before the confirmation are a preview; they never go into the record (AS-04).
  const sinceSec = Math.floor(Date.parse(since) / 1000) * 1000
  const fresh = values.some((v) => !v.saved && Date.parse(v.measured_at) >= sinceSec)
  return (
    <div className="flex flex-col gap-2">
      <div>
        <button type="button" disabled={!fresh || save.isPending} onClick={() => save.mutate()} className={btnPrimary}>
          {values.some((v) => v.saved) ? 'Simpan lagi (titik waktu baru)' : 'Simpan vital ke assessment'}
        </button>
      </div>
      {!fresh && (
        <p className="text-xs text-label">
          {values.some((v) => v.saved) ? 'Semua nilai terbaru sudah tersimpan.' : 'Menunggu nilai yang diukur setelah konfirmasi monitor.'} Tombol aktif saat monitor mengirim nilai baru.
        </p>
      )}
      <ErrorNotice error={save.error} />
    </div>
  )
}

/**
 * Tanda vital from the monitor. Site Medic: states 1–5 with preview and "Simpan vital ke assessment";
 * Alarm Center / doctor: live values of the confirmed monitor only, labelled "belum tersimpan".
 */
export function MonitorVitals({ caseId, siteMedic, disabled = false }: { caseId: string; siteMedic: boolean; disabled?: boolean }) {
  const id = useId()
  const q = useMonitorFeed(caseId)
  const feed: Feed | undefined = q.data
  const now = useNow(true)
  const linked = feed?.monitors.find((m) => m.linked)
  const stale = feed?.state === 'STALE'
  if (!siteMedic && feed && !linked) return null // nothing confirmed yet: no preview outside the Site Medic screen
  return (
    <section className={card} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="mb-3 font-semibold">
        {siteMedic ? 'Tanda vital dari monitor' : 'Monitor (langsung)'}
      </h3>
      <ErrorNotice error={q.error} />
      {!feed ? (
        q.isPending && <p className="text-sm text-label">Memuat…</p>
      ) : feed.state === 'NO_DATA' ? (
        <p className="text-sm text-label">Belum ada data monitor dari kapal ini. Pakai isian vital manual.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {stale && (
            <p role="status" className="rounded-lg bg-amber-bg px-3 py-2 text-sm font-semibold text-amber-text">
              {linked ? `Data monitor terakhir ${age(linked.last_received_at, now)}` : 'Monitor yang dikonfirmasi belum mengirim data'}. Pakai vital manual bila perlu.
            </p>
          )}
          {linked ? (
            <>
              <p className="text-sm">
                <span className="rounded-full bg-chip px-2 py-0.5 text-xs font-semibold text-primary">Contec</span> Monitor <b>{linked.device.external_id}</b>
                {!siteMedic && <span className="text-label"> · Langsung dari monitor, belum tersimpan</span>}
              </p>
              <ValuesTable values={linked.values} now={now} preview={false} caption={`Nilai terbaru monitor ${linked.device.external_id}`} />
              {siteMedic && !disabled && feed.session_id && feed.session_started_at && (
                <SaveToAssessment caseId={caseId} sessionId={feed.session_id} since={feed.session_started_at} values={linked.values} />
              )}
            </>
          ) : (
            feed.monitors.map((m) => (
              <div key={m.device.id} className="flex flex-col gap-2 rounded-lg border border-soft-line p-3">
                <p className="text-sm">
                  Monitor <b>{m.device.external_id}</b> mengirim data · terakhir {formatTime(m.last_received_at)}
                </p>
                <ValuesTable values={m.values} now={now} preview caption={`Pratinjau monitor ${m.device.external_id}`} />
                <p className="text-xs text-label">Konfirmasi monitor di kartu Patient monitor bila terpasang pada pasien ini.</p>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  )
}
