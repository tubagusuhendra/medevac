import { Logo } from '../components/Logo'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { useAuth } from '../features/auth/AuthProvider'
import { roleLabel } from '../features/auth/labels'

type Item = { to: string; label: string; /** Active for any sub-route (e.g. /master/vessels). */ prefix?: boolean }
type Group = { title: string; items: Item[] }

// Menu per role follows docs/mockup-medsa. UI hint only: the backend enforces access (rule 1).
// shortcut: screens not built yet point to placeholder routes; replace as each ticket lands.
const MENU: Record<string, Group[]> = {
  ALARM_CENTER: [
    { title: 'Operasional', items: [{ to: '/', label: 'Antrean kasus' }] },
  ],
  SITE_MEDIC: [{ title: 'Kapal', items: [{ to: '/', label: 'Kasus aktif' }] }],
  DOCTOR: [{ title: 'Konsultasi', items: [{ to: '/', label: 'Kasus saya' }] }],
  PJ_KLINIK: [{ title: 'RME', items: [{ to: '/', label: 'Kelengkapan RME' }] }],
  ADMIN: [{ title: 'Sistem', items: [{ to: '/master', label: 'Master data', prefix: true }] }],
  VIEWER: [{ title: 'Laporan', items: [{ to: '/', label: 'Status kasus' }] }],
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
            {g.items.map((i) => (
              <NavLink
                key={i.to + i.label}
                to={i.to}
                end={!i.prefix}
                className={({ isActive }) =>
                  'flex min-h-10.5 items-center rounded-lg px-2.5 text-sm ' +
                  (isActive ? 'bg-action font-semibold text-white' : 'text-ink-2 hover:bg-canvas')
                }
              >
                {i.label}
              </NavLink>
            ))}
          </div>
        ))}
        <div className="mt-auto flex flex-col gap-1 border-t border-line-soft px-1.5 pt-3.5">
          <div className="text-sm font-medium">{session.user.full_name}</div>
          <div className="text-xs text-muted">{session.user.username}</div>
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
        <main className="mx-auto w-full max-w-350 flex-1 p-6">
          {/* key: leaving a crashed screen clears the error */}
          <ErrorBoundary key={pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
  )
}
