import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { useAuth } from '../auth/AuthProvider'
import { roleLabel } from '../auth/labels'

/** Where each role lands (App.tsx `Home()` uses this too, so Roles and login agree). */
export const ROLE_HOME: Record<string, string> = {
  ADMIN: '/admin',
  ALARM_CENTER: '/alarm-center',
  SITE_MEDIC: '/site-medic',
  DOCTOR: '/doctor',
  VIEWER: '/reports',
}

const STAGES = [
  { no: '01', stage: 'FIELD INTAKE', role: 'SITE_MEDIC', desc: 'Assessment awal di lokasi kerja — triage, vital, dan eskalasi pertama.', bg: 'from-[#0B4A45] to-[#13806F]' },
  { no: '02', stage: 'OPS CONSOLE', role: 'ALARM_CENTER', desc: 'Helpdesk medis — terima laporan, review, eskalasi, koordinasi evakuasi.', bg: 'from-[#0B4A6B] to-[#1380A6]' },
  { no: '03', stage: 'CLINICAL DECISION', role: 'DOCTOR', desc: 'Keputusan klinis jarak jauh — diagnosis, instruksi, rekomendasi evakuasi.', bg: 'from-[#14532D] to-[#2F9E44]' },
] as const

const card = 'rounded-[14px] border border-card-line bg-white p-4'

/** `/roles` (HANDOFF §6.1): role switcher. Demo-only free switching behind `VITE_DEMO_MODE`. */
export function RolesPage() {
  const { session, selectContext } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const demo = import.meta.env.VITE_DEMO_MODE === 'true'
  const active = session?.context?.role_code

  async function enter(scopeId: string, role: string) {
    setBusy(scopeId)
    setError(null)
    try {
      await selectContext(scopeId)
      navigate(ROLE_HOME[role] ?? '/')
    } catch (e) {
      setError(e)
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="font-display text-2xl font-bold">Enter as your operational role</h1>
        <p className="text-sm text-label">Site Medic → Alarm Center → Doctor: satu kasus bergerak lewat tiga peran ini.</p>
      </div>
      <ErrorNotice error={error} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {STAGES.map((s) => {
          const ctx = (session?.contexts ?? []).find((c) => c.role_code === s.role)
          const isActive = active === s.role
          const owns = !!ctx || isActive
          return (
            <section
              key={s.role}
              className={`flex flex-col gap-3 rounded-[18px] bg-linear-135 ${s.bg} p-5 text-white ${owns ? '' : 'opacity-50'}`}
              style={!owns ? { filter: 'grayscale(0.6)' } : undefined}
            >
              <p className="text-[10px] font-semibold tracking-[.14em] opacity-80">
                {s.no} {s.stage}
              </p>
              <h2 className="font-display text-xl font-bold">{roleLabel(s.role)}</h2>
              <p className="text-sm opacity-90">{s.desc}</p>
              <p className="text-xs opacity-80">SIGNED IN AS: {session?.user.full_name}</p>
              <button
                type="button"
                disabled={!owns || busy !== null}
                onClick={() => (isActive ? undefined : ctx && enter(ctx.scope_id, s.role))}
                className="mt-auto h-10 rounded-lg bg-white px-4 text-sm font-semibold text-ink disabled:opacity-60"
              >
                {isActive ? '✓ Active' : busy === ctx?.scope_id ? 'Membuka…' : owns ? 'Enter →' : 'Tidak memiliki akses'}
              </button>
            </section>
          )
        })}
      </div>
      {demo && (
        <div className={card}>
          <p className="mb-2 text-sm font-semibold text-red-text">Mode demo (VITE_DEMO_MODE)</p>
          <p className="mb-3 text-xs text-label">Reset data hanya tersedia di mode ini; produksi tidak menampilkannya.</p>
          <button type="button" disabled className="h-9 rounded-lg border border-input-line bg-white px-3 text-sm font-semibold opacity-60">
            Reset data
          </button>
        </div>
      )}
      <p className="text-xs text-label">
        Tiga role operasional tersedia di akun ini: {(session?.contexts ?? []).map((c) => roleLabel(c.role_code)).join(', ') || '—'}.
      </p>
    </div>
  )
}
