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

const where = (m: Monitor) => (m.active_case_no ? `kasus ${m.active_case_no}` : 'kasus lain')
/** Monitors on the vessel that are confirmed on another case right now. */
const inUseElsewhere = (panel: Panel | undefined) => (panel?.monitors ?? []).filter((m) => m.in_use && m.id !== panel?.session?.device.id)

/** "Monitor X sedang terpasang di kasus Y": confirming it here moves it (old session ends). */
function InUseNotes({ monitors }: { monitors: Monitor[] }) {
  return monitors.map((m) => (
    <p key={m.id} role="status" className="mb-3 rounded-lg bg-chip px-3 py-2 text-sm text-primary">
      Monitor <b>{m.external_id}</b> sedang terpasang di <b>{where(m)}</b>
      {m.recording_running && ' · perekaman berjalan'}
    </p>
  ))
}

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

/**
 * Perekaman vital (docs/specs/VITAL_RECORDING.md, Detail Kasus panel). Everyone with access sees the
 * status; Alarm Center and an accepted doctor see Mulai rekam / Hentikan. Site Medic or Alarm Center
 * confirms the monitor (MonitorSessionCard).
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

  return (
    <section className={card} aria-labelledby="vr-title">
      <h3 id="vr-title" className="mb-3 font-semibold">
        Perekaman vital
      </h3>
      <ErrorNotice error={q.error} />
      {!panel?.session && <InUseNotes monitors={inUseElsewhere(panel)} />}
      {!panel ? (
        q.isPending && <p className="text-sm text-label">Memuat…</p>
      ) : (
        <div className="flex flex-col gap-4">
          {!panel.session ? (
            <p role="note" className="rounded-lg bg-amber-bg px-3 py-2 text-sm text-amber-text">
              Monitor belum dikonfirmasi. Perekaman bisa dimulai setelah Site Medic atau Alarm Center mengonfirmasi monitor terpasang pada pasien.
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
        </div>
      )}
    </section>
  )
}

/**
 * Site Medic / Alarm Center: confirm "monitor X is on this patient" and end the session (VR-01, VR-08).
 * A monitor still active on another case is moved: the API finds that case and ends the session there
 * (confirm only when a recording runs there). Banners: where each monitor is in use, and while a
 * recording runs here (so the monitor is not removed).
 */
/** `notes` false: the Perekaman vital panel next to it already shows where monitors are in use. */
export function MonitorSessionCard({ caseId, disabled, notes = true }: { caseId: string; disabled: boolean; notes?: boolean }) {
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
  const elsewhere = inUseElsewhere(panel)

  async function confirmStart(deviceId: string) {
    const m = elsewhere.find((x) => x.id === deviceId)
    // The API releases the monitor from its old case by itself; ask only when that stops a recording.
    const ok =
      !m?.recording_running ||
      (await confirm({
        title: 'Perekaman sedang berlangsung',
        message: `Perekaman vital sedang berjalan di ${where(m)}. Yakin pindah monitor ${m.external_id} ke kasus ini? Perekaman di sana dihentikan.`,
        confirmLabel: 'Ya, pindahkan',
        danger: true,
      }))
    if (ok) startSession.mutate(deviceId)
  }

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
      {notes && <InUseNotes monitors={elsewhere} />}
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
            if (chosen) void confirmStart(chosen)
          }}
        >
          <label htmlFor={`${id}-dev`} className="text-sm font-semibold">
            Monitor
          </label>
          <select id={`${id}-dev`} value={chosen} disabled={disabled} onChange={(e) => setDevice(e.target.value)} className="h-10 rounded-lg border border-input-line px-3 text-sm">
            <option value="">Pilih monitor…</option>
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.external_id} ({m.vendor} {m.model}){m.in_use ? ` · terpasang di ${where(m)}` : ''}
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
