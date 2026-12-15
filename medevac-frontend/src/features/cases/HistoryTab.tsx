import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'
import { ErrorNotice } from '../../components/ErrorNotice'
import { VitalChart } from './VitalChart'
import { formatTime } from './labels'

type Item = components['schemas']['HistoryItemOut']
type Kind = Item['kind']

const card = 'rounded-[14px] border border-card-line bg-white p-4'
const POLL_MS = 15_000
const KINDS: { kind: Kind; label: string; icon: string }[] = [
  { kind: 'ASSESSMENT', label: 'Assessment', icon: '📝' },
  { kind: 'DOCTOR_DECISION', label: 'Keputusan dokter', icon: '🩺' },
  { kind: 'RECORDING', label: 'Perekaman', icon: '📈' },
  { kind: 'MONITOR_SESSION', label: 'Sesi monitor', icon: '🖥' },
  { kind: 'WORK_LOG', label: 'Work log', icon: '🗒' },
  { kind: 'CASE_EVENT', label: 'Kejadian kasus', icon: '•' },
]
const KIND = Object.fromEntries(KINDS.map((k) => [k.kind, k]))
const RANGES = [
  { key: '15m', label: '15 menit', ms: 15 * 60_000 },
  { key: '1h', label: '1 jam', ms: 60 * 60_000 },
  { key: '6h', label: '6 jam', ms: 6 * 60 * 60_000 },
  { key: 'all', label: 'Sejak kasus dibuka', ms: 0 },
] as const
type RangeKey = (typeof RANGES)[number]['key']

/** Indonesian titles for the codes (rule 14: codes English, labels Indonesian). */
const TITLE: Record<string, string> = {
  CREATE: 'Kasus dibuat',
  SUBMIT_ASSESSMENT: 'Assessment Site Medic dikirim',
  CLAIM: 'Alarm Center mengambil kasus',
  RESOLVE: 'Diselesaikan Alarm Center',
  REQUEST_INFO: 'Alarm Center meminta informasi',
  ESCALATE: 'Dieskalasi ke dokter',
  PROCEED_EVACUATION: 'Lanjut koordinasi evakuasi',
  SUBMIT_CLINICAL: 'Keputusan klinis dokter dikirim',
  UPDATE_EVACUATION: 'Status evakuasi diperbarui',
  CONFIRM_HANDOVER: 'Serah terima RS',
  CLOSE: 'Kasus ditutup',
  DOCTOR_ASSIGNED: 'Dokter ditugaskan',
  DOCTOR_ACCEPT: 'Dokter menerima penugasan',
  DOCTOR_DECLINE: 'Dokter menolak penugasan',
  DOCTOR_REASSIGN: 'Dokter dialihkan',
  MONITOR_SESSION_STARTED: 'Monitor dikonfirmasi terpasang',
  MONITOR_SESSION_ENDED: 'Sesi monitor diakhiri',
  VITAL_RECORDING: 'Perekaman vital',
  ASSESSMENT_UPDATE: 'Update assessment',
  ALARM_CENTER_REVIEW: 'Review Alarm Center',
  ESCALATION: 'Eskalasi',
  CLINICAL_DECISION: 'Keputusan klinis',
  EVACUATION_COORDINATION: 'Koordinasi evakuasi',
  HOSPITAL_HANDOVER: 'Serah terima RS',
  CLOSURE: 'Penutupan',
}
const REC_STATUS: Record<string, string> = { RUNNING: 'Berjalan', COMPLETED: 'Selesai', STOPPED: 'Dihentikan' }
const ROLE: Record<string, string> = { DOCTOR: 'Dokter', ALARM_CENTER: 'Alarm Center', SITE_MEDIC: 'Site Medic', PJ_KLINIK: 'PJ Klinik' }

/** Input time shown only when it differs from the event time by more than a minute (RA-02). */
const late = (i: Item) => Math.abs(Date.parse(i.entered_at) - Date.parse(i.event_at)) > 60_000

/**
 * Tab Riwayat (VITAL_RECORDING.md RA-01..06, phase 1 K-5): one read-only timeline, newest first,
 * filtered by time range and kind. A recording links to the vital chart on its own range.
 */
export function HistoryTab({ caseId, openedAt }: { caseId: string; openedAt: string }) {
  const [range, setRange] = useState<RangeKey>('all')
  const [kinds, setKinds] = useState<Kind[]>([])
  const [focus, setFocus] = useState<{ from: string; to: string } | null>(null)
  const ms = RANGES.find((r) => r.key === range)!.ms
  const q = useQuery({
    queryKey: ['cases', 'history', caseId, range, kinds],
    queryFn: () =>
      unwrap(
        api.GET('/v1/cases/{case_id}/history', {
          params: { path: { case_id: caseId }, query: { from: ms ? new Date(Date.now() - ms).toISOString() : undefined, kind: kinds.length ? kinds : undefined } },
        }),
      ),
    refetchInterval: POLL_MS,
  })
  const toggle = (k: Kind) => setKinds((xs) => (xs.includes(k) ? xs.filter((x) => x !== k) : [...xs, k]))
  const items = q.data ?? []
  return (
    <div className="flex flex-col gap-4">
      <section className={card} aria-labelledby="hist-title">
        <h3 id="hist-title" className="mb-3 font-semibold">
          Riwayat assessment
        </h3>
        <div className="mb-3 flex flex-col gap-2">
          <div role="group" aria-label="Rentang waktu" className="flex flex-wrap gap-1.5">
            {RANGES.map((r) => (
              <button key={r.key} type="button" aria-pressed={range === r.key} onClick={() => setRange(r.key)} className={`h-9 rounded-lg border px-3 text-xs font-semibold ${range === r.key ? 'border-primary bg-chip text-primary' : 'border-input-line bg-white'}`}>
                {r.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Jenis" className="flex flex-wrap gap-1.5">
            {KINDS.map((k) => (
              <button key={k.kind} type="button" aria-pressed={kinds.includes(k.kind)} onClick={() => toggle(k.kind)} className={`h-9 rounded-full border px-3 text-xs ${kinds.includes(k.kind) ? 'border-primary bg-chip font-semibold text-primary' : 'border-input-line bg-white'}`}>
                {k.label}
              </button>
            ))}
          </div>
        </div>
        <ErrorNotice error={q.error} />
        {q.isPending ? (
          <p className="text-sm text-label">Memuat…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-label">Tidak ada riwayat pada filter ini.</p>
        ) : (
          <ol aria-label="Riwayat" className="flex flex-col gap-3 border-l-2 border-soft-line pl-4">
            {items.map((i) => (
              <li key={`${i.kind}-${i.id}`} className="text-sm">
                <p className="font-semibold">
                  <span aria-hidden="true">{KIND[i.kind]?.icon} </span>
                  {TITLE[i.title] ?? i.title}
                  {i.status && <span className="ml-2 rounded-full bg-chip px-2 text-xs font-semibold">{REC_STATUS[i.status] ?? i.status}</span>}
                </p>
                <p className="text-xs text-label">
                  {formatTime(i.event_at)}
                  {late(i) && ` · diinput ${formatTime(i.entered_at)}`} · {i.actor_name}
                  {i.role_code && ` (${ROLE[i.role_code] ?? i.role_code})`}
                </p>
                {i.detail && <p className="mt-0.5 whitespace-pre-wrap">{i.detail}</p>}
                {i.kind === 'RECORDING' && (
                  <button type="button" className="mt-1 text-xs font-semibold text-primary underline" onClick={() => setFocus({ from: i.event_at, to: i.until ?? i.event_at })}>
                    Lihat di grafik
                  </button>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
      {focus && (
        <div className="flex flex-col gap-2">
          <button type="button" className="self-start text-xs font-semibold text-primary underline" onClick={() => setFocus(null)}>
            Tutup grafik perekaman
          </button>
          <VitalChart caseId={caseId} openedAt={openedAt} focus={focus} />
        </div>
      )}
    </div>
  )
}
