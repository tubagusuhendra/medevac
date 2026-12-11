import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const session = (role: string, name: string, username: string) => ({
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u1', username, full_name: name },
  context: { scope_id: 's1', role_code: role, vessel_id: null, vessel_name: null },
  contexts: [],
})
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown) => json(200, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 50 }, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

type Route = (req: Request) => Response
let routes: Record<string, Route>
let who = session('ALARM_CENTER', '[Operator 1]', 'alarm1')

beforeEach(() => {
  window.history.pushState({}, '', '/')
  who = session('ALARM_CENTER', '[Operator 1]', 'alarm1')
  routes = {
    'POST /v1/auth/refresh': () => ok(who),
    'GET /v1/cases': () => ok([]),
    'GET /v1/ref-codes': () => ok([{ code_group: 'PRIORITY', code: 'P1', label: 'P1 Critical', sort_order: 1, active: true }]),
    'GET /v1/vessels': () => ok([]),
    'GET /v1/doctors/me/cases': () => ok([]),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const route = routes[`${req.method} ${url.pathname}`]
      return route ? route(req) : fail(404, 'NOT_FOUND', `${req.method} ${url.pathname}`)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('menu dokter (§6.8)', () => {
  beforeEach(() => {
    who = session('DOCTOR', 'dr. Andi', 'dokter.utama')
    window.history.pushState({}, '', '/')
  })
  const mine = (status: string, n: number) => ({
    assignment: { id: `a${n}`, case_id: `c${n}`, doctor_id: 'd1', status, previous_assignment_id: null, assigned_at: ago(5), responded_at: null, ended_at: null, reason: null, created_at: ago(5) },
    case_no: `MDS-2026-00000${n}`,
    vessel_name: '[Kapal 3]',
    case_status: 'ESCALATED',
    priority_code: 'P1',
    severity_code: 'CRITICAL',
    patient_name: `Pasien ${n}`,
    site_name: 'Alpha',
    clinical_submitted: false,
  })

  it('has Workspace (Roles, Monitor) and Clinical Ops with only "Doctor" (old menus removed)', async () => {
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    expect(within(nav).getByRole('heading', { name: 'Workspace' })).toBeInTheDocument()
    expect(within(nav).getByRole('heading', { name: 'Clinical Ops' })).toBeInTheDocument()
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Roles', 'Monitor', 'Doctor'])
  })

  it('counts consultations that need handling in a badge and ignores finished ones', async () => {
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('ASSIGNED', 1), mine('IN_CONSULTATION', 2), mine('COMPLETED', 3)])
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    expect(await within(nav).findByLabelText('2 kasus perlu ditangani')).toBeInTheDocument()
  })

  it('shows no badge when nothing needs handling', async () => {
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    await within(nav).findByRole('link', { name: /Doctor/ })
    expect(within(nav).queryByLabelText(/perlu ditangani/)).not.toBeInTheDocument()
  })

  it('shows initials and name in the profile chip, "Dokter MEDSA" in its menu; sidebar footer is the version', async () => {
    render(<App />)
    const chip = await screen.findByRole('button', { name: 'Menu profil dr. Andi' })
    expect(within(chip).getByText('DA')).toBeInTheDocument()
    await userEvent.click(chip)
    expect(within(screen.getByRole('menu', { name: 'Profil' })).getByText(/Dokter MEDSA/)).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Menu utama' })
    expect(within(nav).getByText('v0.1 · MEDSA')).toBeInTheDocument()
  })
})

describe('sidebar yang bisa diciutkan', () => {
  beforeEach(() => {
    localStorage.clear()
    who = session('DOCTOR', 'dr. Andi', 'dokter.utama') // a role whose menu has named links
    window.history.pushState({}, '', '/')
  })

  it('collapses to an icon rail, keeps every item reachable by its name, and remembers the choice', async () => {
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    const toggle = within(nav).getByRole('button', { name: 'Ciutkan menu samping' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(toggle)
    const open = within(nav).getByRole('button', { name: 'Buka menu samping' })
    expect(open).toHaveAttribute('aria-expanded', 'false')
    expect(localStorage.getItem('medsa.sidebar.collapsed')).toBe('1')
    // Text is hidden visually only: links keep their accessible names.
    expect(within(nav).getByRole('link', { name: /Doctor/ })).toBeInTheDocument()
    await userEvent.click(open)
    expect(within(nav).getByRole('button', { name: 'Ciutkan menu samping' })).toBeInTheDocument()
    expect(localStorage.getItem('medsa.sidebar.collapsed')).toBe('0')
  })

  it('starts collapsed when the saved preference says so', async () => {
    localStorage.setItem('medsa.sidebar.collapsed', '1')
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    expect(within(nav).getByRole('button', { name: 'Buka menu samping' })).toBeInTheDocument()
  })

  it('does not crash when storage is blocked (private mode); the choice just is not remembered', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    // Nothing is saved, but the click must not throw and the screen must still respond.
    await userEvent.click(within(nav).getByRole('button', { name: 'Ciutkan menu samping' }))
    expect(within(nav).getByRole('button', { name: 'Ciutkan menu samping' })).toBeInTheDocument() // not remembered, still usable
    expect(set).toHaveBeenCalled()
    get.mockRestore()
    set.mockRestore()
  })
})

describe('admin (§6.7)', () => {
  it('lands on /admin with on-duty doctors and the Admin menu', async () => {
    who = session('ADMIN', 'Admin', 'admin')
    routes['GET /v1/doctors/on-duty'] = () => ok([{ id: 'd1', full_name: 'dr. Andi', duty_type: 'MAIN', busy: false }])
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Administrasi' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin')
    expect(await screen.findByText(/dr\. Andi · utama/)).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Menu utama' })
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Roles', 'Monitor', 'Admin', 'User', 'Master data', 'Integrasi perangkat'])
  })
})

describe('drawer menu on a phone', () => {
  it('☰ opens the menu with focus inside; a link, ✕ or Escape closes it and focus returns to ☰', async () => {
    render(<App />)
    const open = await screen.findByRole('button', { name: 'Buka menu' })
    expect(open).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(open)
    expect(open).toHaveAttribute('aria-expanded', 'true')
    const close = within(screen.getByRole('navigation', { name: 'Menu utama' })).getByRole('button', { name: 'Tutup menu' })
    expect(close).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(open).toHaveAttribute('aria-expanded', 'false')
    expect(open).toHaveFocus()
    await userEvent.click(open)
    await userEvent.click(screen.getByRole('link', { name: 'Reports' }))
    expect(open).toHaveAttribute('aria-expanded', 'false')
    expect(window.location.pathname).toBe('/reports')
  })

  it('always shows the medical-responsibility footer and no longer prints the old line', async () => {
    render(<App />)
    const footer = await screen.findByRole('contentinfo')
    expect(footer).toHaveTextContent(
      'Sistem ini merupakan platform pendukung koordinasi layanan medis darurat dan dokumentasi klinis. Seluruh keputusan medis tetap menjadi tanggung jawab tenaga medis yang berwenang.',
    )
    expect(screen.queryByText(/MEDSA mencatat koordinasi kasus/)).not.toBeInTheDocument()
  })

  it('the same footer is on the login screen', async () => {
    routes['POST /v1/auth/refresh'] = () => fail(401, 'UNAUTHENTICATED', 'Belum login')
    window.history.pushState({}, '', '/login')
    render(<App />)
    expect(await screen.findByRole('contentinfo')).toHaveTextContent('Seluruh keputusan medis tetap menjadi tanggung jawab tenaga medis yang berwenang.')
  })
})
