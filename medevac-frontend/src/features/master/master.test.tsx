import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const admin = {
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u1', username: 'admin', full_name: '[Admin]' },
  context: { scope_id: 's1', role_code: 'ADMIN', vessel_id: null, vessel_name: null },
  contexts: [],
}
const contact = (over = {}) => ({ id: 'c1', name: '[IGD]', role: 'IGD', phone: '+62-1', ...over })
const facility = (over: Record<string, unknown> = {}) => ({
  id: 'f1', code: 'RS-BPN-001', name: 'RS [A]', facility_type: 'GENERAL_B', city: 'Balikpapan', address: null,
  lat: null, lon: null, phone: null, emergency_phone: null, email: null, has_emergency: true, has_helipad: false,
  capabilities: ['ICU'], active: true, updated_at: '2026-12-01T00:00:00Z', contacts: [contact()], ...over,
})
const vessel = (over: Record<string, unknown> = {}) => ({
  id: 'v1', code: 'VSL-001', name: '[Kapal 1]', timezone: 'Asia/Jakarta', active: true,
  updated_at: '2026-12-01T00:00:00Z', contacts: [], ...over,
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown, status = 200) => json(status, { success: true, request_id: RID, data, meta: null, error: null })
const fail = (status: number, code: string, message: string, details: unknown[] = []) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details } })

type Route = (req: Request, body: Record<string, unknown> | null) => Response
let routes: Record<string, Route>
const calls: { method: string; path: string; search: string; body: Record<string, unknown> | null }[] = []

const OPTIONS: Record<string, unknown[]> = {
  FACILITY_TYPE: [{ code_group: 'FACILITY_TYPE', code: 'GENERAL_B', label: 'RS Umum Kelas B', sort_order: 1, active: true }],
  FACILITY_CAPABILITY: [
    { code_group: 'FACILITY_CAPABILITY', code: 'ICU', label: 'ICU', sort_order: 1, active: true },
    { code_group: 'FACILITY_CAPABILITY', code: 'TRAUMA', label: 'Trauma', sort_order: 2, active: true },
  ],
}

beforeEach(() => {
  calls.length = 0
  window.history.pushState({}, '', '/master/referral-facilities')
  routes = {
    'POST /v1/auth/refresh': () => ok(admin),
    'GET /v1/referral-facilities': () => ok([facility(), facility({ id: 'f2', code: 'RS-SMD-001', name: 'RS [C]', city: 'Samarinda', active: false, capabilities: [], contacts: [] })]),
    'GET /v1/vessels': () => ok([vessel()]),
    'GET /v1/ref-codes': (r) => ok(OPTIONS[new URL(r.url).searchParams.get('group') ?? ''] ?? []),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const isJson = req.headers.get('content-type')?.includes('json')
      const text = req.method === 'GET' || !isJson ? '' : await req.clone().text()
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null
      calls.push({ method: req.method, path: url.pathname, search: url.search, body })
      const generic = url.pathname.replace(/\/v1\/(referral-facilities|vessels)\/[^/]+/, '/v1/$1/:id').replace(/\/contacts\/[^/]+$/, '/contacts/:cid')
      const route = routes[`${req.method} ${url.pathname}`] ?? routes[`${req.method} ${generic}`]
      return route ? route(req, body) : fail(404, 'NOT_FOUND', `${req.method} ${url.pathname}`)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path)
const rowOf = async (text: string) => (await screen.findByRole('button', { name: text })).closest('tr') as HTMLElement

describe('a broken screen', () => {
  it('shows a message and keeps the menu when the API shape does not match (old backend without contacts)', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined) // React logs the caught crash
    window.history.pushState({}, '', '/master/vessels')
    const { contacts: _drop, ...legacy } = vessel()
    routes['GET /v1/vessels'] = () => ok([legacy])
    render(<App />)
    expect(await screen.findByText('Layar ini tidak dapat ditampilkan')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Master data' })).toBeInTheDocument() // menu still there
    expect(screen.getByRole('button', { name: 'Muat ulang' })).toBeInTheDocument()
    expect(quiet).toHaveBeenCalled()
  })
})

describe('master data', () => {
  it('lists the rows of a resource, including inactive ones, with Indonesian labels', async () => {
    render(<App />)
    const table = await screen.findByRole('table', { name: 'Daftar RS rujukan' })
    expect(await within(table).findByRole('row', { name: /RS-BPN-001/ })).toHaveTextContent('Aktif')
    expect(within(table).getByRole('row', { name: /RS-SMD-001/ })).toHaveTextContent('Nonaktif')
  })

  it('searches in the browser without calling the API again', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'RS-BPN-001' })
    const before = sent('GET', '/v1/referral-facilities').length
    await userEvent.type(screen.getByRole('searchbox'), 'samarinda')
    expect(screen.queryByRole('button', { name: 'RS-BPN-001' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'RS-SMD-001' })).toBeInTheDocument()
    await userEvent.type(screen.getByRole('searchbox'), 'zzz')
    expect(await screen.findByText(/Tidak ada RS yang cocok/)).toBeInTheDocument()
    expect(sent('GET', '/v1/referral-facilities')).toHaveLength(before)
  })

  it('only shows the sub-menus that exist and marks the rest as coming later', async () => {
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Master data' })
    expect(within(nav).getByRole('link', { name: 'Kapal dan kontak' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Jadwal dokter' })).toBeInTheDocument()
    expect(within(nav).getByText('Aturan SLA dan GPS')).toHaveAttribute('aria-disabled', 'true')
  })

  it('shows a scroll arrow only on the side that has more tabs', async () => {
    // jsdom has no layout: fake a strip 300 px wide with 900 px of tabs.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900)
    const { container } = render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Master data' })
    const arrows = () => [...container.querySelectorAll('button[aria-hidden="true"]')].map((b) => b.textContent)
    await waitFor(() => expect(arrows()).toEqual(['›']))
    nav.scrollLeft = 600
    nav.dispatchEvent(new Event('scroll'))
    await waitFor(() => expect(arrows()).toEqual(['‹']))
    vi.restoreAllMocks()
  })

  it('opens a row in the form via the URL and keeps the code read-only', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'RS-BPN-001' }))
    expect(window.location.search).toBe('?item=f1')
    expect(await screen.findByRole('heading', { name: 'Ubah RS-BPN-001' })).toBeInTheDocument()
    expect(screen.getByLabelText('Kode')).toBeDisabled()
    expect(screen.getByLabelText('Nama')).toHaveValue('RS [A]')
    // Options load after the form mounts; the saved type must still be selected.
    await waitFor(() => expect(screen.getByLabelText('Jenis / kelas')).toHaveValue('GENERAL_B'))
    expect(await screen.findByRole('checkbox', { name: 'ICU' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Trauma' })).not.toBeChecked()
  })

  it('saves only after a change and sends the typed body to PUT', async () => {
    routes['PUT /v1/referral-facilities/:id'] = (_r, b) => ok(facility({ ...b, name: b?.name }))
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'RS-BPN-001' }))
    const save = await screen.findByRole('button', { name: 'Simpan perubahan' })
    expect(save).toBeDisabled()
    await userEvent.clear(screen.getByLabelText('Nama'))
    await userEvent.type(screen.getByLabelText('Nama'), 'RS [[Baru]')
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Trauma' }))
    await userEvent.click(save)
    await waitFor(() => expect(sent('PUT', '/v1/referral-facilities/f1')).toHaveLength(1))
    const body = sent('PUT', '/v1/referral-facilities/f1')[0].body!
    expect(body).toMatchObject({ name: 'RS [Baru]', capabilities: ['ICU', 'TRAUMA'], lat: null, lon: null, active: true })
    expect(body).not.toHaveProperty('code')
    expect(await screen.findByText('Tersimpan.')).toBeInTheDocument()
    expect(await rowOf('RS-BPN-001')).toHaveTextContent('RS [Baru]')
  })

  it('validates before sending and shows messages next to the fields', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah RS' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Tambah RS' }))
    expect(await screen.findByText('Isi nama RS')).toBeInTheDocument()
    expect(screen.getByText('Pilih jenis RS')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Latitude'), '95')
    await userEvent.click(screen.getByRole('button', { name: 'Tambah RS' }))
    expect(await screen.findByText('Latitude harus -90 sampai 90')).toBeInTheDocument()
    expect(sent('POST', '/v1/referral-facilities')).toHaveLength(0)
  })

  it('creates a row and then opens it for editing', async () => {
    routes['POST /v1/referral-facilities'] = (_r, b) => ok(facility({ id: 'f9', ...b, code: b?.code, contacts: [] }), 201)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah RS' }))
    await userEvent.type(await screen.findByLabelText('Kode'), 'rs-new-1')
    await userEvent.type(screen.getByLabelText('Nama'), 'RS [[Baru]')
    await userEvent.type(screen.getByLabelText('Kota'), 'Balikpapan')
    await waitFor(() => expect(screen.getByLabelText('Jenis / kelas')).toBeEnabled())
    await userEvent.selectOptions(screen.getByLabelText('Jenis / kelas'), 'GENERAL_B')
    await userEvent.click(screen.getByRole('button', { name: 'Tambah RS' }))
    await waitFor(() => expect(sent('POST', '/v1/referral-facilities')).toHaveLength(1))
    expect(sent('POST', '/v1/referral-facilities')[0].body).toMatchObject({ code: 'rs-new-1', facility_type: 'GENERAL_B', active: true })
    await waitFor(() => expect(window.location.search).toBe('?item=f9'))
  })

  it('shows a duplicate code (409) under the code field with the request id', async () => {
    routes['POST /v1/referral-facilities'] = () => fail(409, 'CONFLICT', 'Kode RS-BPN-001 sudah dipakai')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah RS' }))
    await userEvent.type(await screen.findByLabelText('Kode'), 'RS-BPN-001')
    await userEvent.type(screen.getByLabelText('Nama'), 'RS [[X]')
    await userEvent.type(screen.getByLabelText('Kota'), 'Balikpapan')
    await waitFor(() => expect(screen.getByLabelText('Jenis / kelas')).toBeEnabled())
    await userEvent.selectOptions(screen.getByLabelText('Jenis / kelas'), 'GENERAL_B')
    await userEvent.click(screen.getByRole('button', { name: 'Tambah RS' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Kode RS-BPN-001 sudah dipakai')
    expect(alert).toHaveTextContent(RID)
    expect(screen.getByLabelText('Kode')).toHaveAccessibleDescription(/sudah dipakai/)
  })

  it('adds and removes a contact', async () => {
    routes['POST /v1/referral-facilities/:id/contacts'] = (_r, b) =>
      ok(facility({ contacts: [contact(), contact({ id: 'c2', ...b })] }), 201)
    routes['DELETE /v1/referral-facilities/:id/contacts/:cid'] = () => ok(facility({ contacts: [] }))
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'RS-BPN-001' }))
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah kontak' }))
    await userEvent.type(screen.getByLabelText('Nama kontak'), '[[Admisi]')
    await userEvent.type(screen.getByLabelText('Nomor kontak'), '+62-2')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan kontak' }))
    await waitFor(() => expect(sent('POST', '/v1/referral-facilities/f1/contacts')).toHaveLength(1))
    expect(sent('POST', '/v1/referral-facilities/f1/contacts')[0].body).toEqual({ name: '[Admisi]', role: null, phone: '+62-2' })
    expect(await screen.findByText(/\[Admisi\]/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Hapus kontak [IGD]' }))
    await waitFor(() => expect(sent('DELETE', '/v1/referral-facilities/f1/contacts/c1')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByText(/\[IGD\]/)).not.toBeInTheDocument())
  })

  it('requires saving a new row before adding contacts', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah RS' }))
    expect(await screen.findByText('Simpan dulu, lalu tambahkan kontak.')).toBeInTheDocument()
  })

  it('works for another resource through the same screen (vessels)', async () => {
    window.history.pushState({}, '', '/master/vessels')
    routes['POST /v1/vessels'] = (_r, b) => ok(vessel({ id: 'v7', ...b }), 201)
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Kapal dan kontak' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'VSL-001' })).toBeInTheDocument()
    expect(sent('GET', '/v1/vessels')[0].search).toContain('status=all')
    await userEvent.click(screen.getByRole('button', { name: '+ Tambah kapal' }))
    await userEvent.type(await screen.findByLabelText('Kode'), 'vsl-007')
    await userEvent.type(screen.getByLabelText('Nama'), '[[Kapal 7]')
    await userEvent.click(screen.getByRole('button', { name: 'Tambah kapal' }))
    await waitFor(() => expect(sent('POST', '/v1/vessels')).toHaveLength(1))
    expect(sent('POST', '/v1/vessels')[0].body).toEqual({ code: 'vsl-007', name: '[Kapal 7]', timezone: 'Asia/Jakarta', active: true })
  })

  it('deletes a future duty shift only after the modal is confirmed', async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString()
    const shift = { id: 's1', doctor_id: 'd1', doctor_name: 'dr. [Uji]', vessel_id: null, vessel_name: null, starts_at: future, ends_at: future, duty_type: 'MAIN' }
    routes['GET /v1/duty-shifts'] = () => ok([shift])
    routes['GET /v1/users'] = () => ok([])
    routes['DELETE /v1/duty-shifts/s1'] = () => ok(null)
    window.history.pushState({}, '', '/master/duty-shifts?item=s1')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Hapus jadwal' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Hapus jadwal ini?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(sent('DELETE', '/v1/duty-shifts/s1')).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Hapus jadwal' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Hapus jadwal' }))
    await waitFor(() => expect(sent('DELETE', '/v1/duty-shifts/s1')).toHaveLength(1))
  })

  it('detaches a device from its vessel only after the modal is confirmed', async () => {
    const device = { id: 'dv1', vendor: 'Contec', model: 'CMS8000', type: 'MONITOR', external_id: 'SN-1', vessel_id: 'v1', vessel_name: '[Kapal A]', installed_at: '2026-01-01T00:00:00Z', verified_at: null }
    routes['GET /v1/devices'] = () => ok([device])
    routes['POST /v1/devices/dv1/placement'] = (_r, body) => ok({ ...device, vessel_id: body?.vessel_id ?? null, vessel_name: null, installed_at: null })
    window.history.pushState({}, '', '/master/devices?item=dv1')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Lepas dari kapal' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Lepas dari [Kapal A]?' })
    expect(sent('POST', '/v1/devices/dv1/placement')).toHaveLength(0)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Lepas' }))
    await waitFor(() => expect(sent('POST', '/v1/devices/dv1/placement')).toHaveLength(1))
    expect(sent('POST', '/v1/devices/dv1/placement')[0].body).toMatchObject({ vessel_id: null })
  })

  it('redirects an unknown resource to the first one', async () => {
    window.history.pushState({}, '', '/master/nope')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Kapal dan kontak' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/master/vessels')
  })

  it('shows an empty state with the next step when there is nothing yet', async () => {
    routes['GET /v1/referral-facilities'] = () => ok([])
    render(<App />)
    expect(await screen.findByText(/Belum ada RS\. Pilih “Tambah RS”/)).toBeInTheDocument()
  })

  it('shows the API error with the request id when the list fails', async () => {
    routes['GET /v1/referral-facilities'] = () => fail(403, 'FORBIDDEN_ROLE', 'Role tidak berwenang untuk aksi ini')
    render(<App />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Role tidak berwenang untuk aksi ini')
    expect(alert).toHaveTextContent(RID)
  })
})

describe('users, role and vessel (ADM-05)', () => {
  const user = (over: Record<string, unknown> = {}) => ({
    id: 'u9', username: 'medic9', full_name: '[Medic 9]', phone: null, is_active: true, specialty: null,
    updated_at: '2026-12-01T00:00:00Z', scopes: [], ...over,
  })
  const scope = { id: 's9', role_code: 'SITE_MEDIC', vessel_id: 'v1', vessel_name: '[Kapal 1]', starts_at: '2026-12-01T00:00:00Z', ends_at: null }

  it('creates a user with an initial password, then gives them Site Medic on a vessel', async () => {
    window.history.pushState({}, '', '/master/users') // old link: redirects to /users
    routes['GET /v1/users'] = () => ok([])
    routes['POST /v1/users'] = (_r, b) => ok(user({ username: b!.username, full_name: b!.full_name }), 201)
    routes['POST /v1/users/u9/scopes'] = () => ok(user({ scopes: [scope] }), 201)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah user' }))
    await userEvent.type(screen.getByLabelText('Username'), 'medic9')
    await userEvent.type(screen.getByLabelText('Nama lengkap'), '[[Medic 9]')
    await userEvent.type(screen.getByLabelText('Password awal'), 'pendek')
    await userEvent.click(screen.getByRole('button', { name: 'Tambah user' }))
    expect(await screen.findByText('Minimal 10 karakter')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Password awal'), '-tambahan')
    await userEvent.click(screen.getByRole('button', { name: 'Tambah user' }))
    await waitFor(() => expect(sent('POST', '/v1/users')).toHaveLength(1))
    expect(sent('POST', '/v1/users')[0].body).toMatchObject({ username: 'medic9', password: 'pendek-tambahan', is_active: true })

    // Saved: the panel now edits the user (password field gone) and shows User Role.
    expect(await screen.findByText('Belum ada role. User belum bisa login sampai diberi role.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Password awal')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '+ Tambah role' }))
    const save = screen.getByRole('button', { name: 'Tambah role' })
    expect(save).toBeDisabled() // no role picked yet
    await userEvent.click(screen.getByRole('radio', { name: /Site Medic/ }))
    expect(screen.getByRole('radio', { name: 'Semua kapal' })).toBeDisabled() // Site Medic: one vessel only
    expect(screen.getByRole('radio', { name: 'Satu kapal' })).toBeChecked()
    expect(save).toBeDisabled()
    await userEvent.selectOptions(await screen.findByLabelText('Pilih kapal'), 'v1')
    await userEvent.click(save)
    await waitFor(() => expect(sent('POST', '/v1/users/u9/scopes')).toHaveLength(1))
    expect(sent('POST', '/v1/users/u9/scopes')[0].body).toMatchObject({ role_code: 'SITE_MEDIC', vessel_id: 'v1', starts_at: null, ends_at: null })
    const table = screen.getByRole('table', { name: 'Daftar User' })
    expect(await within(table).findByText('Site Medic di [Kapal 1]')).toBeInTheDocument()
  })

  it('changes the vessel of a role with Ubah, and removes a role after an in-place confirmation', async () => {
    window.history.pushState({}, '', '/users?item=u9')
    routes['GET /v1/vessels'] = () => ok([vessel(), vessel({ id: 'v2', code: 'VSL-002', name: '[Kapal 2]' })])
    routes['GET /v1/users'] = () => ok([user({ scopes: [scope] })])
    routes['PUT /v1/users/u9/scopes/s9'] = () => ok(user({ scopes: [{ ...scope, id: 's10', vessel_id: 'v2', vessel_name: '[Kapal 2]' }] }))
    routes['DELETE /v1/users/u9/scopes/s10'] = () => ok(user())
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah Site Medic di [Kapal 1]' }))
    await userEvent.selectOptions(await screen.findByLabelText('Pilih kapal'), 'v2')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan role' }))
    await waitFor(() => expect(sent('PUT', '/v1/users/u9/scopes/s9')).toHaveLength(1))
    expect(sent('PUT', '/v1/users/u9/scopes/s9')[0].body).toMatchObject({ role_code: 'SITE_MEDIC', vessel_id: 'v2' })

    await userEvent.click(await screen.findByRole('button', { name: 'Hapus Site Medic di [Kapal 2]' }))
    expect(sent('DELETE', '/v1/users/u9/scopes/s10')).toHaveLength(0) // asks first
    await userEvent.click(screen.getByRole('button', { name: 'Ya, hapus' }))
    await waitFor(() => expect(sent('DELETE', '/v1/users/u9/scopes/s10')).toHaveLength(1))
    expect(await screen.findByText('Belum ada role. User belum bisa login sampai diberi role.')).toBeInTheDocument()
  })

  it('Admin, Alarm Center and other roles can work on all vessels (default) or one vessel', async () => {
    window.history.pushState({}, '', '/users?item=u9')
    routes['GET /v1/users'] = () => ok([user()])
    routes['POST /v1/users/u9/scopes'] = () => ok(user(), 201)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ Tambah role' }))
    await userEvent.click(screen.getByRole('radio', { name: /Alarm Center/ }))
    expect(screen.getByRole('radio', { name: 'Semua kapal' })).toBeChecked()
    expect(screen.queryByLabelText('Pilih kapal')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Tambah role' }))
    await waitFor(() => expect(sent('POST', '/v1/users/u9/scopes')).toHaveLength(1))
    expect(sent('POST', '/v1/users/u9/scopes')[0].body).toMatchObject({ role_code: 'ALARM_CENTER', vessel_id: null })
  })
})

describe('export / import', () => {
  const report = (over: Record<string, unknown> = {}) => ({
    sheet: 'referral_facilities',
    new: 1,
    changed: 1,
    same: 3,
    errors: [],
    changes: [
      { row: 2, key: 'RS-NEW', action: 'NEW', fields: {} },
      { row: 3, key: 'RS-BPN-001', action: 'CHANGED', fields: { name: ['RS [A]', 'RS [A2]'] } },
    ],
    ...over,
  })
  const preview = (over: Record<string, unknown> = {}) => ({
    import_id: 'i1', menu: 'referral-facilities', expires_at: '2026-12-14T08:00:00Z', has_errors: false, sheets: [report()], new_users: [], ...over,
  })
  const upload = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Import' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Unggah file…' }))
    const file = new File(['x'], 'rs.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    await userEvent.upload(screen.getByLabelText('File impor RS rujukan'), file)
  }

  it('uploads as multipart, shows old -> new, applies after confirmation and reloads the list', async () => {
    routes['POST /v1/admin/data/referral-facilities/imports'] = () => ok(preview())
    routes['POST /v1/admin/data/referral-facilities/imports/i1/apply'] = () => ok({ menu: 'referral-facilities', sheets: [report()], new_users: [] })
    render(<App />)
    await upload()
    const dialog = await screen.findByRole('dialog', { name: 'Pratinjau impor RS rujukan' })
    const up = vi.mocked(fetch).mock.calls.map((c) => c[0] as Request).find((r) => r.url.endsWith('/imports'))
    expect(up?.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
    expect(within(dialog).getByText(/Baru 1 · Diubah 1 · Tetap 3 · Error 0/)).toBeInTheDocument()
    expect(within(dialog).getByText('name: RS [A] → RS [A2]')).toBeInTheDocument()
    const lists = sent('GET', '/v1/referral-facilities').length
    await userEvent.click(within(dialog).getByRole('button', { name: 'Terapkan' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Terapkan' }))
    await waitFor(() => expect(sent('POST', '/v1/admin/data/referral-facilities/imports/i1/apply')).toHaveLength(1))
    await waitFor(() => expect(sent('GET', '/v1/referral-facilities').length).toBeGreaterThan(lists))
  })

  it('a file with errors lists them by Excel row and cannot be applied', async () => {
    routes['POST /v1/admin/data/referral-facilities/imports'] = () =>
      ok(preview({ has_errors: true, sheets: [report({ errors: [{ row: 4, column: 'city', message: 'Field required' }], changes: [] })] }))
    render(<App />)
    await upload()
    const dialog = await screen.findByRole('dialog', { name: 'Pratinjau impor RS rujukan' })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Ada baris error')
    expect(within(dialog).getByText('Baris 4, kolom city: Field required')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Terapkan' })).toBeDisabled()
  })

  it('Riwayat lists export and import runs of this menu from the audit', async () => {
    routes['GET /v1/admin/data/referral-facilities/history'] = () =>
      ok([
        { action: 'IMPORT_MASTER', at: '2026-12-14T07:00:00Z', by: 'admin', sha256: 'abcdef1234567890', rows: { referral_facilities: { new: 2, changed: 1, same: 3 } } },
        { action: 'EXPORT_MASTER', at: '2026-12-14T06:00:00Z', by: 'admin', sha256: '0123456789abcdef', rows: { referral_facilities: 5 } },
      ])
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Import' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Riwayat' }))
    const dialog = await screen.findByRole('dialog', { name: 'Riwayat export/import RS rujukan' })
    expect(await within(dialog).findByText('referral_facilities: baru 2, diubah 1')).toBeInTheDocument()
    expect(within(dialog).getByText('referral_facilities 5')).toBeInTheDocument()
    expect(within(dialog).getByText('abcdef123456')).toBeInTheDocument()
  })
})

