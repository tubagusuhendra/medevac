import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useAuth } from '../auth/AuthProvider'
import { ApiError } from '../../api/client'
import { useCase, usePriorities, type CaseOut } from './api'
import { CaseActions } from './CaseActions'
import { CaseHistory } from './CaseHistory'
import { DoctorCard } from './DoctorCard'
import { PositionCard } from './PositionCard'
import { ASSIGNMENT_LABEL, PRIORITY_CLASS, STATUS_LABEL, elapsed, formatTime } from './labels'

const card = 'rounded-lg border border-line-soft bg-white p-5'

/** One of the four summary tiles under the header (DetailKasus.html). */
function Tile({ label, value, note, muted }: { label: string; value: string; note?: ReactNode; muted?: boolean }) {
  return (
    <div className="rounded-lg border border-line-soft bg-white px-4 py-3.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-0.5 text-base font-semibold ${muted ? 'text-muted' : ''}`}>{value}</dd>
      {note && <dd className="mt-0.5 text-xs text-muted">{note}</dd>}
    </div>
  )
}

/** Ticks once a second only while the case is open; a closed case shows a fixed duration. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])
  return now
}

/** A clinical card that has no data yet: says what will appear here and who fills it. */
function Pending({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={card}>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-2 text-sm text-muted">{children}</p>
    </section>
  )
}

function Summary({ c }: { c: CaseOut }) {
  const doctor = c.doctor
  return (
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile label="Status operasional" value={STATUS_LABEL[c.operational_status]} note={c.pic ? `PIC ${c.pic.full_name}` : 'Belum ada PIC'} />
      <Tile
        label="Dokter"
        value={doctor ? ASSIGNMENT_LABEL[doctor.status] : 'Belum ada'}
        muted={!doctor}
        note={doctor ? doctor.full_name : 'Belum ada dokter ditugaskan'}
      />
      <Tile label="Medevac" value="Belum ada" muted note="Menunggu keputusan dokter" />
      <Tile label="Catatan klinis" value="Belum ada" muted note="Belum ada catatan dari dokter" />
    </dl>
  )
}

/**
 * Full-page case detail (docs/mockup-medsa/DetailKasus.html). Everything the API provides today:
 * status, PIC, doctor, position, history, and the Alarm Center actions. Clinical cards (assessment,
 * vitals, doctor decision note) have no API yet (D8), so they show an honest empty state instead of
 * invented data.
 */
export function CaseDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { session } = useAuth()
  const priorities = new Map((usePriorities().data ?? []).map((p) => [p.code, p.label]))
  const detail = useCase(id ?? null)
  const heading = useRef<HTMLHeadingElement>(null)
  const c = detail.data
  const now = useNow(!!c && !c.closed_at)
  const role = session?.context?.role_code

  useEffect(() => {
    heading.current?.focus()
  }, [c?.id])

  // Out-of-scope and missing cases are both 404 (existence is not leaked), so one message covers both.
  const notFound = detail.error instanceof ApiError && detail.error.status === 404

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight">
          {c ? c.case_no : 'Detail kasus'}
        </h1>
        {c?.priority_code && (
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${PRIORITY_CLASS[c.priority_code] ?? 'bg-line-soft'}`}>
            {priorities.get(c.priority_code) ?? c.priority_code}
          </span>
        )}
        {c && <span className="text-sm text-ink-soft">{c.vessel ? `${c.vessel.code} · ${c.vessel.name}` : 'Kapal belum terkonfirmasi'}</span>}
        <div className="flex-1" />
        {c?.reported_at && (
          <p className="text-sm text-muted">
            {c.closed_at ? 'Durasi (berhenti saat ditutup)' : 'Berjalan'}{' '}
            <span className={`text-xl font-bold tabular-nums ${c.closed_at ? 'text-ink' : 'text-warn'}`}>{elapsed(c.reported_at, now, c.closed_at)}</span>
          </p>
        )}
        <Link to={role === 'ALARM_CENTER' ? '/alarm-center' : '/'} className="text-sm font-medium text-action underline underline-offset-2 hover:text-action-hover">
          Kembali ke {role === 'DOCTOR' ? 'kasus saya' : 'antrean'}
        </Link>
      </div>

      {detail.isPending && (
        <p role="status" className="text-sm text-muted">
          Memuat kasus…
        </p>
      )}
      {notFound ? (
        <div role="alert" className={card}>
          <p className="font-semibold">Kasus tidak ditemukan</p>
          <p className="mt-1 text-sm text-muted">Nomor kasus salah, atau kasus ini di luar cakupan kapal Anda.</p>
          <button type="button" onClick={() => navigate('/')} className="mt-3 h-9 rounded-md border border-line bg-white px-3 text-sm font-semibold hover:border-action">
            Kembali
          </button>
        </div>
      ) : (
        detail.error && <ErrorNotice error={detail.error} />
      )}

      {c && (
        <>
          <Summary c={c} />
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-5">
              <Pending title="Assessment Site Medic">Belum ada assessment dari Site Medic. Isinya muncul di sini setelah Site Medic mengirim assessment.</Pending>
              <Pending title="Vital terakhir">Belum ada tanda vital yang tercatat untuk kasus ini.</Pending>
              <section aria-label="Posisi kapal" className={card}>
                <PositionCard caseId={c.id} position={c.position} canRecord={role === 'ALARM_CENTER' && !!c.vessel && c.operational_status !== 'CLOSED'} />
              </section>
              <CaseHistory caseId={c.id} />
            </div>
            <div className="flex min-w-0 flex-col gap-5">
              <section aria-label="Dokter dan tindakan" className={`${card} flex flex-col gap-4`}>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted">Laporan pertama</dt>
                    <dd className="mt-0.5 font-medium">{c.reported_at ? formatTime(c.reported_at) : '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Dibuka</dt>
                    <dd className="mt-0.5 font-medium">{formatTime(c.created_at)}</dd>
                  </div>
                  {c.closed_at && (
                    <div>
                      <dt className="text-xs text-muted">Ditutup</dt>
                      <dd className="mt-0.5 font-medium">{formatTime(c.closed_at)}</dd>
                    </div>
                  )}
                </dl>
                <DoctorCard c={c} canAssign={role === 'ALARM_CENTER'} />
                {/* Case status actions belong to Alarm Center; the server refuses them for a doctor. */}
                {role === 'ALARM_CENTER' && <CaseActions c={c} />}
              </section>
              <Pending title="Catatan keputusan dokter">Formulir keputusan dokter dan instruksi untuk Site Medic menyusul di tiket berikutnya (D8).</Pending>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
