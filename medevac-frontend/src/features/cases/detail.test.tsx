import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'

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
const kase = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  case_no: 'MDS-2026-000014',
  vessel: { id: 'v3', code: 'VSL-003', name: '[Kapal 3]' },
  priority_code: 'P1',
  operational_status: 'IN_PROGRESS',
  pic: { id: 'u2', full_name: 'Rina' },
  related_case_id: null,
  reported_at: ago(21),
  closed_at: null,
  created_at: ago(20),
  updated_at: ago(2),
  doctor: null,
  position: null,
  ...over,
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
  window.history.pushState({}, '', '/cases/c1')
  who = session('ALARM_CENTER', '[Operator 1]', 'alarm1')
  routes = {
    'POST /v1/auth/refresh': () => ok(who),
    'GET /v1/cases': () => ok([]),
    'GET /v1/intake-reports': () => ok([]),
    'GET /v1/cases/c1': () => ok(kase()),
    'GET /v1/cases/c1/events': () => ok([]),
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

describe('detail kasus (halaman penuh)', () => {
  it('shows the case number, priority label, vessel and the four summary tiles', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'MDS-2026-000014', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('P1 Critical')).toBeInTheDocument()
    expect(screen.getByText('VSL-003 · [Kapal 3]')).toBeInTheDocument()
    expect(screen.getByText('In Progress')).toBeInTheDocument()
    expect(screen.getByText('PIC Rina')).toBeInTheDocument()
    expect(screen.getByText('Belum ada dokter ditugaskan')).toBeInTheDocument()
    expect(screen.getByText('Menunggu keputusan dokter')).toBeInTheDocument()
  })

  it('shows the active doctor in the tile with the Indonesian status', async () => {
    routes['GET /v1/cases/c1'] = () => ok(kase({ doctor: { assignment_id: 'a1', doctor_id: 'd1', full_name: 'dr. Andi', status: 'ACCEPTED' } }))
    render(<App />)
    const tiles = await screen.findByText('Status operasional')
    const dl = tiles.closest('dl') as HTMLElement
    expect(within(dl).getByText('Diterima')).toBeInTheDocument()
    expect(within(dl).getByText('dr. Andi')).toBeInTheDocument()
  })

  it('does not invent clinical data: assessment, vitals and the doctor note say they are empty', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'MDS-2026-000014', level: 1 })
    expect(screen.getByText(/Belum ada assessment dari Site Medic/)).toBeInTheDocument()
    expect(screen.getByText(/Belum ada tanda vital/)).toBeInTheDocument()
    expect(screen.getByText(/Formulir keputusan dokter dan instruksi untuk Site Medic menyusul/)).toBeInTheDocument()
  })

  it('shows the running duration while the case is open', async () => {
    render(<App />)
    expect(await screen.findByText('Berjalan')).toBeInTheDocument()
  })

  it('shows a fixed duration for a closed case', async () => {
    routes['GET /v1/cases/c1'] = () => ok(kase({ operational_status: 'CLOSED', closed_at: ago(1) }))
    render(<App />)
    expect(await screen.findByText(/Durasi \(berhenti saat ditutup\)/)).toBeInTheDocument()
    expect(screen.queryByText('Berjalan')).not.toBeInTheDocument()
  })

  it('offers case actions to Alarm Center only', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'MDS-2026-000014', level: 1 })
    expect(screen.getByRole('heading', { name: 'Aksi' })).toBeInTheDocument()
  })

  it('hides case actions from a doctor', async () => {
    who = session('DOCTOR', 'dr. Andi', 'dokter.utama')
    render(<App />)
    await screen.findByRole('heading', { name: 'MDS-2026-000014', level: 1 })
    expect(screen.queryByRole('heading', { name: 'Aksi' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Kembali ke kasus saya' })).toBeInTheDocument()
  })

  it('says "not found" for a missing or out-of-scope case (the API answers 404 for both)', async () => {
    routes['GET /v1/cases/c1'] = () => fail(404, 'NOT_FOUND', 'Kasus tidak ditemukan')
    render(<App />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Kasus tidak ditemukan')
    expect(alert).toHaveTextContent(/di luar cakupan kapal Anda/)
  })

  it('links back to the queue', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('link', { name: 'Kembali ke antrean' }))
    await waitFor(() => expect(window.location.pathname).toBe('/alarm-center'))
  })

  it('the queue side panel links to the full page', async () => {
    window.history.pushState({}, '', '/intake?case=c1')
    routes['GET /v1/cases'] = () => ok([kase()])
    render(<App />)
    const link = await screen.findByRole('link', { name: 'Lihat detail kasus' })
    expect(link).toHaveAttribute('href', '/cases/c1')
  })
})

describe('menu dokter sesuai mockup', () => {
  beforeEach(() => {
    who = session('DOCTOR', 'dr. Andi', 'dokter.utama')
    window.history.pushState({}, '', '/intake')
  })
  const mine = (status: string, n: number) => ({
    assignment: { id: `a${n}`, case_id: `c${n}`, doctor_id: 'd1', status, previous_assignment_id: null, assigned_at: ago(5), responded_at: null, ended_at: null, reason: null, created_at: ago(5) },
    case_no: `MDS-2026-00000${n}`,
    vessel_name: '[Kapal 3]',
    case_status: 'IN_PROGRESS',
  })

  it('has the group "Clinical Ops" with "Konsultasi dokter" and a disabled "Kelengkapan RME"', async () => {
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Menu utama' })
    expect(within(nav).getByRole('heading', { name: 'Clinical Ops' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: /Konsultasi dokter/ })).toBeInTheDocument()
    // The label sits next to the icon inside the disabled item (aria-disabled is on that wrapper).
    expect(within(nav).getByText('Kelengkapan RME').closest('[aria-disabled]')).toHaveAttribute('aria-disabled', 'true')
    expect(within(nav).queryByRole('link', { name: /Kasus saya/ })).not.toBeInTheDocument()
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
    await within(nav).findByRole('link', { name: /Konsultasi dokter/ })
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
    window.history.pushState({}, '', '/intake')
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
    expect(within(nav).getByRole('link', { name: /Konsultasi dokter/ })).toBeInTheDocument()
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
