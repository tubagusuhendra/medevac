import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../features/auth/AuthProvider'
import { roleLabel } from '../features/auth/labels'

/**
 * Phone layout for Site Medic (Rancangan Teknis: "Site Medic mobile-first, role lain desktop";
 * mockups LaporCepat.html and Assessment.html): dark title bar, a scrolling body and an action bar
 * that stays at the bottom of the screen. No side menu. On a wide screen the column is centred and
 * limited to a readable width instead of stretching.
 *
 * `100dvh` (not `vh`) so the bottom bar is not hidden behind a phone browser's address bar.
 */
export function MobileLayout({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string
  subtitle?: string
  /** Bottom bar content (the primary button). Stays visible while the body scrolls. */
  actions?: ReactNode
  children: ReactNode
}) {
  const { session, logout } = useAuth()
  const navigate = useNavigate()
  const ctx = session?.context
  if (!session || !ctx) return null

  return (
    <div className="flex min-h-dvh justify-center bg-canvas">
      <div className="flex h-dvh w-full max-w-120 flex-col bg-canvas sm:border-x sm:border-line-soft">
        <header className="flex items-center gap-3 bg-ink px-5 py-4 text-white">
          <div className="min-w-0 flex-1">
            <h1 className="text-lg leading-tight font-bold">{title}</h1>
            <p className="text-xs text-on-ink-muted">{subtitle ?? ctx.vessel_name ?? 'Semua kapal'}</p>
            <p className="text-xs text-on-ink-muted">
              {session.user.full_name} ({roleLabel(ctx.role_code)})
            </p>
          </div>
          <button
            type="button"
            onClick={() => logout().then(() => navigate('/login', { replace: true }))}
            className="min-h-11 shrink-0 rounded-md px-2 text-sm text-on-ink-muted underline underline-offset-2 hover:text-white"
          >
            Keluar
          </button>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
        {actions && <div className="border-t border-line-soft bg-white px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{actions}</div>}
      </div>
    </div>
  )
}
