import { Logo } from '../components/Logo'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { useAuth } from '../features/auth/AuthProvider'
import { roleLabel } from '../features/auth/labels'
import { useMyCases } from '../features/doctor/api'

type Item = {
  to: string
  label: string
  /** Active for any sub-route (e.g. /master/vessels). */
  prefix?: boolean
  /** Screen not built yet: shown disabled (mockup lists it) so the scope stays visible. */
  soon?: boolean
}
type Group = { title: string; items: Item[] }

// Menu per role follows docs/mockup-medsa. UI hint only: the backend enforces access (rule 1).
// shortcut: screens not built yet point to placeholder routes; replace as each ticket lands.
const MENU: Record<string, Group[]> = {
  ALARM_CENTER: [
    { title: 'Operasional', items: [{ to: '/', label: 'Antrean kasus' }] },
  ],
  SITE_MEDIC: [{ title: 'Kapal', items: [{ to: '/', label: 'Kasus aktif' }] }],
  // DetailKasus.html: group "Klinis" with the consultation list and the RME completeness list.
  DOCTOR: [
    {
      title: 'Klinis',
      items: [
        { to: '/', label: 'Konsultasi dokter' },
        { to: '/rme', label: 'Kelengkapan RME', soon: true },
      ],
    },
  ],
  PJ_KLINIK: [{ title: 'RME', items: [{ to: '/', label: 'Kelengkapan RME' }] }],
  ADMIN: [{ title: 'Sistem', items: [{ to: '/master', label: 'Master data', prefix: true }] }],
  VIEWER: [{ title: 'Laporan', items: [{ to: '/', label: 'Status kasus' }] }],
}

/** "[Operator 1]" -> "O1", "dr. Andi" -> "DA": first letters of the first two words, ignoring brackets. */
const initials = (name: string) =>
  name
    .replace(/[[\]().]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('')

/** Caption under the name; the mockup shows "Dokter MEDSA" for a doctor. */
const roleCaption = (role: string) => (role === 'DOCTOR' ? 'Dokter MEDSA' : roleLabel(role))

/** Number of consultations waiting for this doctor (assigned, accepted or in consultation). */
function ActiveBadge({ active }: { active: boolean }) {
  const mine = useMyCases()
  const n = (mine.data ?? []).filter((m) => ['ASSIGNED', 'ACCEPTED', 'IN_CONSULTATION'].includes(m.assignment.status)).length
  if (n === 0) return null
  return (
    <span aria-label={`${n} kasus perlu ditangani`} className={`ml-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold ${active ? 'bg-white text-action-hover' : 'bg-line-soft text-ink-2'}`}>
      {n}
    </span>
  )
}

export function DesktopLayout() {
  const { session, logout } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const ctx = session?.context
  if (!session || !ctx) return null
  const groups = MENU[ctx.role_code] ?? []
  const canSwitch = session.contexts.length > 1

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <nav
        aria-label="Menu utama"
        className="flex flex-col gap-1 border-line-soft bg-white px-3.5 py-5 md:w-62 md:border-r"
      >
        <div className="mb-2.5 flex items-center gap-3 border-b border-line-soft px-1.5 pb-4">
          <Logo className="size-10" />
          <div className="leading-tight">
            <div className="font-semibold">MEDSA</div>
            <div className="text-sm text-muted">Kapal Pertamina</div>
          </div>
        </div>
        {groups.map((g) => (
          <div key={g.title}>
            <h2 className="px-2.5 pt-3.5 pb-1.5 text-xs font-semibold text-muted">{g.title}</h2>
            {g.items.map((i) =>
              i.soon ? (
                <span key={i.label} aria-disabled="true" title="Menyusul di tiket berikutnya" className="flex min-h-10.5 cursor-not-allowed items-center rounded-lg px-2.5 text-sm text-muted">
                  {i.label}
                </span>
              ) : (
              <NavLink
                key={i.to + i.label}
                to={i.to}
                end={!i.prefix}
                className={({ isActive }) =>
                  'flex min-h-10.5 items-center rounded-lg px-2.5 text-sm ' +
                  (isActive ? 'bg-action font-semibold text-white' : 'text-ink-2 hover:bg-canvas')
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="flex-1">{i.label}</span>
                    {i.to === '/' && ctx.role_code === 'DOCTOR' && <ActiveBadge active={isActive} />}
                  </>
                )}
              </NavLink>
              ),
            )}
          </div>
        ))}
        <div className="mt-auto border-t border-line-soft px-1.5 pt-3.5">
          <div className="flex items-center gap-2.5">
            <div aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-line-soft text-xs font-bold text-action-hover">
              {initials(session.user.full_name)}
            </div>
            <div className="min-w-0 leading-tight">
              <div className="text-sm font-semibold break-words">{session.user.full_name}</div>
              <div className="truncate text-xs text-muted">{roleCaption(ctx.role_code)}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => logout().then(() => navigate('/login', { replace: true }))}
            className="mt-2 self-start text-sm text-muted underline underline-offset-2 hover:text-ink"
          >
            Keluar
          </button>
        </div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-4 bg-ink px-6 py-3 text-white">
          <div className="text-sm text-on-ink-muted">
            {roleLabel(ctx.role_code)}, {ctx.vessel_name ?? 'semua kapal'}
          </div>
          <div className="flex-1" />
          <div className="rounded-md bg-ink-2 px-2.5 py-1.5 text-sm">
            {session.user.full_name} ({roleLabel(ctx.role_code)})
          </div>
          {canSwitch && (
            <button
              type="button"
              onClick={() => navigate('/select-context')}
              className="rounded-md bg-ink-2 px-2.5 py-1.5 text-sm hover:bg-ink-3"
            >
              Ganti peran
            </button>
          )}
        </header>
        <main className="w-full max-w-400 flex-1 p-6">
          {/* key: leaving a crashed screen clears the error */}
          <ErrorBoundary key={pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
  )
}
