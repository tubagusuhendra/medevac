import type { ReactNode } from 'react'
import { Logo } from '../components/Logo'
import { NavIcon, type NavIconName } from '../components/NavIcon'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { DisclaimerFooter } from '../components/DisclaimerFooter'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { useAuth } from '../features/auth/AuthProvider'
import { roleLabel } from '../features/auth/labels'
import { useMyCases } from '../features/doctor/api'
import { useCollapsed } from '../lib/useCollapsed'
import { useEffect, useRef, useState } from 'react'

type Item = {
  to: string
  label: string
  icon: NavIconName
  /** Active for any sub-route (e.g. /master/vessels). */
  prefix?: boolean
  /** Screen not built yet: shown disabled (mockup lists it) so the scope stays visible. */
  soon?: boolean
}
type Group = { title: string; items: Item[] }

// Menu per role follows HANDOFF §6.8. UI hint only: the backend enforces access (rule 1).
const WORKSPACE: Group = {
  title: 'Workspace',
  items: [
    { to: '/roles', label: 'Roles', icon: 'users' },
    // Monitor page is only a placeholder (no device data); the route stays, the menu entry is hidden.
  ],
}
const ROLE_MENU: Record<string, Group[]> = {
  ALARM_CENTER: [
    {
      title: 'Clinical Ops',
      items: [{ to: '/alarm-center', label: 'Alarm Center', icon: 'siren' }],
    },
    { title: 'System', items: [{ to: '/reports', label: 'Reports', icon: 'report' }] },
  ],
  SITE_MEDIC: [
    {
      title: 'Clinical Ops',
      items: [
        { to: '/site-medic', label: 'Site Medic', icon: 'stethoscope' },
      ],
    },
  ],
  DOCTOR: [{ title: 'Clinical Ops', items: [{ to: '/doctor', label: 'Doctor', icon: 'pulse' }] }],
  PJ_KLINIK: [{ title: 'RME', items: [{ to: '/', label: 'Kelengkapan RME', icon: 'file', soon: true }] }],
  ADMIN: [
    {
      title: 'System',
      items: [
        { to: '/admin', label: 'Admin', icon: 'shield' },
        { to: '/users', label: 'User', icon: 'users' },
        { to: '/master', label: 'Master data', icon: 'database', prefix: true },
        { to: '/gateway', label: 'Integrasi perangkat', icon: 'pulse', prefix: true },
      ],
    },
  ],
  VIEWER: [{ title: 'System', items: [{ to: '/reports', label: 'Status kasus', icon: 'report' }] }],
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

/** User chip top right (§6.8): opens a menu with the role and "Keluar". Escape or outside click closes it. */
function ProfileMenu({ name, initial, caption, onSwitch, onPassword, onLogout }: { name: string; initial: string; caption: string; onSwitch?: () => void; onPassword: () => void; onLogout: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  const item = 'block w-full px-3.5 py-2.5 text-left text-sm hover:bg-page'
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Menu profil ${name}`}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-10 items-center gap-2 rounded-xl border border-input-line py-1 pr-2.5 pl-1 hover:border-primary aria-expanded:border-primary"
      >
        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-lg bg-primary text-xs font-bold text-white">
          {initial}
        </span>
        <span className="text-[13px] font-semibold max-sm:hidden">{name}</span>
        <span aria-hidden="true" className="text-xs text-label">▾</span>
      </button>
      {open && (
        <div role="menu" aria-label="Profil" className="absolute right-0 z-30 mt-1.5 w-60 rounded-xl border border-card-line bg-white py-1 shadow-lg">
          <div className="border-b border-soft-line px-3.5 py-2.5">
            <p className="text-sm font-semibold break-words">{name}</p>
            <p className="text-xs text-label">{caption}</p>
          </div>
          {onSwitch && (
            <button type="button" role="menuitem" onClick={() => (setOpen(false), onSwitch())} className={item}>
              Ganti peran
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => (setOpen(false), onPassword())} className={item}>
            Ganti password
          </button>
          <button type="button" role="menuitem" onClick={() => (setOpen(false), onLogout())} className={`${item} text-red-text`}>
            Keluar
          </button>
        </div>
      )}
    </div>
  )
}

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

/**
 * Sidebar toggle icon (collapse.png): a framed panel with the bar on the left and an arrow.
 * Open -> arrow points left ("close the panel"); collapsed -> arrow points right ("open it").
 */
/** "Kam, 03 Des · 21.50" (prototype header), refreshed every 30 s. */
function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])
  const day = now.toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit', month: 'short' })
  const time = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
  return (
    <time dateTime={now.toISOString()} className="hidden text-[13px] text-body lg:block">
      {day} · {time}
    </time>
  )
}

function PanelIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="M9 3v18" />
      <path d={collapsed ? 'm14 9 3 3-3 3' : 'm16 9-3 3 3 3'} />
    </svg>
  )
}

/**
 * App frame (HANDOFF §6.8): sidebar MEDSA / EMERGENCY OPS (sticky, collapsible), header with screen title,
 * OPS chip, date-time, "Systems nominal" and the user chip, and the disclaimer under every page.
 * Routed screens render through `<Outlet />`; a screen that picks its own frame passes `children`.
 */
export function AppShell({ children, title }: { children?: ReactNode; title?: string } = {}) {
  const { session, logout } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [collapsed, toggle] = useCollapsed()
  // Phone (< md): the sidebar is an off-canvas drawer opened from the ☰ button in the header.
  const [drawer, setDrawer] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const closeDrawer = () => (setDrawer(false), menuButton.current?.focus())
  useEffect(() => {
    if (!drawer) return
    closeButton.current?.focus() // focus moves into the drawer; it returns to ☰ on close
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (setDrawer(false), menuButton.current?.focus())
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [drawer])
  const ctx = session?.context
  if (!session || !ctx) return null
  const groups = [WORKSPACE, ...(ROLE_MENU[ctx.role_code] ?? [])]
  const canSwitch = session.contexts.length > 1
  const initial = initials(session.user.full_name)

  return (
    <div className="flex h-dvh flex-col">
      {/* Window-high frame: footer is the frozen last row under sidebar and content; only the content column scrolls. */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {drawer && <button type="button" tabIndex={-1} aria-label="Tutup menu" onClick={closeDrawer} className="fixed inset-0 z-30 bg-ink/40 md:hidden" />}
        {/*
          The sidebar is as tall as the window and stays put while the page scrolls (sticky + h-dvh):
          only the menu in the middle scrolls if it is long, the logo stays on top and the user footer
          stays at the bottom. Collapsed = icon rail; it is a disclosure (aria-expanded), see
          https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/
        */}
        {/* Phone: fixed drawer sliding in from the left; closed = off screen and `invisible` (out of
            tab order and screen readers). Picking a link closes it. */}
        <nav
          id="main-menu"
          aria-label="Menu utama"
          onClick={(e) => (e.target as HTMLElement).closest('a') && setDrawer(false)}
          className={`flex flex-col border-sidebar-line bg-sidebar max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:w-72 max-md:border-r max-md:shadow-xl max-md:transition-transform md:shrink-0 md:border-r md:transition-[width] ${drawer ? '' : 'max-md:invisible max-md:-translate-x-full'} ${collapsed ? 'md:w-18' : 'md:w-62'}`}
        >
          {/* Same fixed height as the header (h-18) so both bottom borders form one line. */}
          <div className={`flex h-18 shrink-0 items-center gap-3 border-b border-line-soft px-3.5 ${collapsed ? 'md:justify-center md:px-2' : ''}`}>
            <Logo className="size-10" />
            <div className={`min-w-0 flex-1 leading-tight ${collapsed ? 'md:hidden' : ''}`}>
              <div className="font-display text-[17px] font-bold">MEDSA</div>
              <div className="text-[10px] font-semibold tracking-[.12em] text-label">EMERGENCY OPS</div>
            </div>
            <button
              type="button"
              onClick={toggle}
              aria-expanded={!collapsed}
              aria-controls="sidebar-body"
              aria-label={collapsed ? 'Buka menu samping' : 'Ciutkan menu samping'}
              className={`hidden size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-white text-ink-2 hover:border-action hover:text-action md:flex ${collapsed ? 'md:absolute md:top-20 md:left-4.5 md:z-10' : ''}`}
            >
              <PanelIcon collapsed={collapsed} />
            </button>
            <button
              ref={closeButton}
              type="button"
              onClick={closeDrawer}
              aria-label="Tutup menu"
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-white text-lg text-ink-2 md:hidden"
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>

          <div id="sidebar-body" className={`flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3.5 py-3 ${collapsed ? 'md:px-2 md:pt-14' : ''}`}>
            {groups.map((g) => (
              <div key={g.title}>
                <h2 className={`px-2.5 pt-3.5 pb-1.5 text-[10px] font-semibold tracking-[.14em] text-label uppercase ${collapsed ? 'md:sr-only' : ''}`}>{g.title}</h2>
                {g.items.map((i) => {
                  return i.soon ? (
                    <span key={i.label} aria-disabled="true" title="Menyusul di tiket berikutnya" className={`flex min-h-10.5 cursor-not-allowed items-center rounded-lg px-2.5 text-sm text-muted ${collapsed ? 'md:justify-center md:px-0' : ''}`}>
                      <NavIcon name={i.icon} className={`size-5 ${collapsed ? 'md:mr-0' : 'mr-2.5'}`} />
                      <span className={collapsed ? 'md:sr-only' : ''}>{i.label}</span>
                    </span>
                  ) : (
                    <NavLink
                      key={i.to + i.label}
                      to={i.to}
                      end={!i.prefix}
                      title={collapsed ? i.label : undefined}
                      className={({ isActive }) =>
                        `flex min-h-10.5 items-center rounded-lg px-2.5 text-sm ${collapsed ? 'md:justify-center md:px-0' : ''} ` +
                        (isActive ? 'bg-primary font-semibold text-white' : 'text-body hover:bg-white')
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <NavIcon name={i.icon} className={`size-5 ${collapsed ? 'md:mr-0' : 'mr-2.5'}`} />
                          <span className={`flex-1 ${collapsed ? 'md:sr-only' : ''}`}>{i.label}</span>
                          {i.to === '/doctor' && <ActiveBadge active={isActive} />}
                        </>
                      )}
                    </NavLink>
                  )
                })}
              </div>
            ))}
          </div>

          <p className={`border-t border-line-soft px-3.5 py-3 text-[11px] text-label ${collapsed ? 'md:px-0 md:text-center' : ''}`}>v0.1 · MEDSA</p>
        </nav>

        {/* relative: absolute children (sr-only file inputs, labels) stay inside this scroller; without it
            they are placed against the window and stretch the page below the footer. */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          {/* Frozen while the page scrolls (web reference). Sticky panels below use top-24 to clear it. */}
          {/* One row, fixed h-18 = logo block height, so both bottom borders are one line at every width. */}
          <header className="sticky top-0 z-20 flex h-18 shrink-0 items-center gap-3 border-b border-line-soft bg-white px-4 md:gap-4.5 md:px-5">
            <button
              ref={menuButton}
              type="button"
              onClick={() => setDrawer(true)}
              aria-expanded={drawer}
              aria-controls="main-menu"
              aria-label="Buka menu"
              className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-input-line bg-white text-ink-2 md:hidden"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex min-w-0 items-center gap-2">
                <p className="shrink-0 text-[17px] font-bold">{title ?? roleLabel(ctx.role_code)}</p>
                <span className="shrink-0 rounded-md border border-input-line px-1.5 text-[11px] font-semibold text-body">OPS</span>
                {/* Working context chosen at login (FR-01): role and vessel scope. */}
                <span className="hidden min-w-0 truncate rounded-md bg-chip px-1.5 text-[11px] font-semibold text-primary sm:inline">
                  {roleLabel(ctx.role_code)}, {ctx.vessel_name ?? 'semua kapal'}
                </span>
              </div>
              <p className="truncate text-xs text-label">Emergency medical incident coordination</p>
            </div>
            <Clock />
            {/* Clock and status hide on narrow screens to keep the row. */}
            <p className="hidden items-center gap-1.5 rounded-full border border-input-line px-2.5 py-1 text-xs font-semibold text-ok-text lg:flex">
              <span aria-hidden="true" className="size-1.75 rounded-full bg-ok-dot" />
              Systems nominal
            </p>
            <ProfileMenu
              name={session.user.full_name}
              initial={initial}
              caption={`${roleCaption(ctx.role_code)} · ${ctx.vessel_name ?? 'semua kapal'}`}
              onSwitch={canSwitch ? () => navigate('/select-context') : undefined}
              onPassword={() => navigate('/change-password')}
              onLogout={() => logout().then(() => navigate('/login', { replace: true }))}
            />
          </header>
          {/* No max-width cap: a capped, non-centered main left a dead strip of empty canvas on the
              right on wide monitors. The queue table and detail panel each control their own width. */}
          <main className="w-full flex-1 p-6">
            {/* key: leaving a crashed screen clears the error */}
            <ErrorBoundary key={pathname}>
              {children ?? <Outlet />}
            </ErrorBoundary>
          </main>
        </div>
      </div>
      <DisclaimerFooter />
    </div>
  )
}
