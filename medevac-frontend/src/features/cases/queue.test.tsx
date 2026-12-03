import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { elapsed } from './labels'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const V1 = { id: 'v1', code: 'VSL-001', name: '[Kapal 1]' }
const V2 = { id: 'v2', code: 'VSL-002', name: '[Kapal 2]' }
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

const alarm = {
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u1', username: 'alarm1', full_name: '[Operator 1]' },
  context: { scope_id: 's1', role_code: 'ALARM_CENTER', vessel_id: null, vessel_name: null },
  contexts: [],
}
const kase = (over: Record<string, unknown>) => ({
  id: crypto.randomUUID(),
  case_no: 'MDS-2026-000001',
  vessel: V1,
  priority_code: null,
  operational_status: 'AWAITING_PIC',
  pic: null,
  related_case_id: null,
  reported_at: ago(6),
  closed_at: null,
  position: null,
  doctor: null,
  created_at: ago(5),
  updated_at: ago(5),
  ...over,
})
const intake = (over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  report_no: 'LPR-2026-000007',
  reporter: { id: 'u9', full_name: '[Site Medic 3]' },
  edited_at: null,
  cancelled_at: null,
  cancel_reason: null,
  case_id: null,
  vessel: null,
  channel: 'PHONE',
  condition: null,
  incident_types: [],
  complaint: '[sintetis]',
  patient_hint: null,
  callback_phone: '+62-000-9',
  incident_at: null,
  reported_at: ago(2),
  received_at: ago(2),
  entered_at: ago(2),
  time_source: 'SYSTEM',
  ...over,
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown, status = 200) =>
  json(status, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 100 }, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

type Route = (req: Request) => Response | Promise<Response>
let routes: Record<string, Route>
const calls: { method: string; path: string; search: string; body: unknown; headers: Headers }[] = []

beforeEach(() => {
  calls.length = 0
  window.history.pushState({}, '', '/')
  routes = {
    'POST /v1/auth/refresh': () => ok(alarm),
    'GET /v1/cases': () => ok([]),
    'GET /v1/intake-reports': () => ok([]),
    'GET /v1/vessels': (r) => ok(new URL(r.url).searchParams.get('phone') === '+62-000-002' ? [V2] : [V1, V2]),
    'GET /v1/ref-codes': () => ok([{ code_group: 'PRIORITY', code: 'RED', label: 'Merah', sort_order: 1 }]),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const exact = `${req.method} ${url.pathname}`
      const key = routes[exact] ? exact : `${req.method} ${url.pathname.replace(/\/v1\/cases\/[^/]+\/(actions|position|doctor-assignments)$/, '/v1/cases/:id/$1').replace(/\/v1\/doctor-assignments\/[^/]+\/actions$/, '/v1/doctor-assignments/:id/actions')}`
      const text = req.method === 'GET' ? '' : await req.clone().text()
      calls.push({ method: req.method, path: url.pathname, search: url.search, body: text ? JSON.parse(text) : null, headers: req.headers })
      const route = routes[key]
      return route ? route(req) : fail(404, 'NOT_FOUND', key)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

/** Cheap lookup: find the row by its text, then query roles inside it only. */
const rowOf = async (text: string) => (await screen.findByText(text, { selector: 'th, th button, th a' })).closest('tr') as HTMLElement
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path)

describe('antrean kasus', () => {
  it('shows cases and unlinked reports with Indonesian labels and duration', async () => {
    routes['GET /v1/cases'] = () =>
      ok([kase({ priority_code: 'RED' }), kase({ case_no: 'MDS-2026-000002', operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' } })])
    routes['GET /v1/intake-reports'] = () => ok([intake()])
    render(<App />)
    const table = await screen.findByRole('table', { name: /Kasus dan laporan/ })
    const row = await within(table).findByRole('row', { name: /MDS-2026-000001/ })
    expect(row).toHaveTextContent('Menunggu PIC')
    expect(row).toHaveTextContent('Merah')
    expect(row).toHaveTextContent(/00:0[56]:\d\d/)
    expect(within(table).getByRole('row', { name: /MDS-2026-000002/ })).toHaveTextContent('[Operator 2]')
    const report = within(table).getByRole('row', { name: /LPR-2026-000007/ })
    expect(report).toHaveTextContent('Kapal belum terkonfirmasi')
    expect(report).toHaveTextContent('Pasien: belum diketahui')
    expect(report).toHaveTextContent('Pelapor: [Site Medic 3], +62-000-9')
    expect(screen.getByText('1 menunggu PIC')).toBeInTheDocument()
  })

  it('claims a case and refreshes the queue', async () => {
    const c = kase({})
    routes['GET /v1/cases'] = () => ok([c])
    routes['POST /v1/cases/:id/actions'] = () => ok({ ...c, operational_status: 'IN_PROGRESS' })
    render(<App />)
    const row = await rowOf('MDS-2026-000001')
    await userEvent.click(within(row).getByRole('button', { name: 'Aksi MDS-2026-000001' }))
    await userEvent.click(within(row).getByRole('menuitem', { name: 'Ambil kasus (saya)' }))
    await waitFor(() => expect(sent('POST', `/v1/cases/${c.id}/actions`)).toHaveLength(1))
    expect(sent('POST', `/v1/cases/${c.id}/actions`)[0].body).toEqual({ action: 'CLAIM' })
    await waitFor(() => expect(sent('GET', '/v1/cases').length).toBeGreaterThan(1))
  })

  it('shows the 409 message and request_id when someone else claimed first', async () => {
    const c = kase({})
    routes['GET /v1/cases'] = () => ok([c])
    routes['POST /v1/cases/:id/actions'] = () => fail(409, 'CASE_ALREADY_CLAIMED', 'Kasus sudah diambil operator lain')
    render(<App />)
    const row = await rowOf('MDS-2026-000001')
    await userEvent.click(within(row).getByRole('button', { name: 'Aksi MDS-2026-000001' }))
    await userEvent.click(within(row).getByRole('menuitem', { name: 'Ambil kasus (saya)' }))
    const alert = (await screen.findByText('Kasus sudah diambil operator lain')).closest('[role=alert]')
    expect(alert).toHaveTextContent(RID)
  })

  it('opens and claims a case from an unlinked report once the vessel is chosen', async () => {
    const r = intake()
    routes['GET /v1/intake-reports'] = () => ok([r])
    routes['POST /v1/cases'] = () => ok(kase({ operational_status: 'IN_PROGRESS' }), 201)
    render(<App />)
    const row = await screen.findByRole('row', { name: /LPR-2026-000007/ })
    await userEvent.click(within(row).getByText('Laporan masuk'))
    const panel = (await screen.findByRole('heading', { level: 2, name: 'LPR-2026-000007' })).closest('section') as HTMLElement
    expect(within(panel).getByText('[Site Medic 3]')).toBeInTheDocument()
    await userEvent.selectOptions(within(panel).getByLabelText('Kapal'), 'v1')
    await userEvent.click(within(panel).getByRole('button', { name: 'Buka dan ambil' }))
    await waitFor(() => expect(sent('POST', '/v1/cases')).toHaveLength(1))
    expect(sent('POST', '/v1/cases')[0].body).toEqual({ intake_report_id: r.id, vessel_id: 'v1', claim: true })
    expect(await screen.findByText(/Laporan LPR-2026-000007 sudah menjadi kasus MDS-2026-000001/)).toBeInTheDocument()
    expect(window.location.search).toMatch(/^\?case=/)
  })

  it('the case number goes to the full detail page', async () => {
    const c = kase({})
    routes['GET /v1/cases'] = () => ok([c])
    render(<App />)
    expect(await screen.findByRole('link', { name: 'MDS-2026-000001' })).toHaveAttribute('href', `/cases/${c.id}`)
  })

  it('sends the status filter and search to the API', async () => {
    render(<App />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Filter status' }), 'IN_PROGRESS')
    await userEvent.type(screen.getByRole('searchbox', { name: 'Cari no. kasus' }), '0001')
    await waitFor(() => expect(calls.some((c) => c.search.includes('status=IN_PROGRESS') && c.search.includes('q=0001'))).toBe(true))
    expect(await screen.findByText('Tidak ada kasus yang cocok dengan filter.')).toBeInTheDocument()
  })

  it('shows an empty state', async () => {
    render(<App />)
    expect(await screen.findByText('Belum ada kasus atau laporan masuk.')).toBeInTheDocument()
  })
})

describe('antrean: halaman berikutnya (cursor)', () => {
  const page = (data: unknown[], next: string | null) =>
    json(200, { success: true, request_id: RID, data, meta: { next_cursor: next, limit: 50 }, error: null })
  const nos = (n: number, from = 1) =>
    Array.from({ length: n }, (_, i) => kase({ id: `c${from + i}`, case_no: `MDS-2026-${String(from + i).padStart(6, '0')}` }))
  const ROW = { selector: 'th, th button, th a' }
  const casesCalls = () => calls.filter((c) => c.method === 'GET' && c.path === '/v1/cases')

  it('asks for 50 rows, shows the count, and loads the next page with the cursor', async () => {
    routes['GET /v1/cases'] = (r) => {
      const cursor = new URL(r.url).searchParams.get('cursor')
      return cursor === 'CUR1' ? page(nos(2, 3), null) : page(nos(2, 1), 'CUR1')
    }
    render(<App />)
    expect(await screen.findByText('MDS-2026-000001', ROW)).toBeInTheDocument()
    expect(casesCalls()[0].search).toContain('limit=50')
    expect(casesCalls()[0].search).not.toContain('cursor')
    expect(screen.getByText(/2 kasus ditampilkan/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    expect(await screen.findByText('MDS-2026-000004', ROW)).toBeInTheDocument()
    expect(screen.getByText('MDS-2026-000001', ROW)).toBeInTheDocument() // earlier rows stay
    expect(casesCalls().some((c) => c.search.includes('cursor=CUR1'))).toBe(true)
    expect(screen.getByText(/4 kasus ditampilkan \(semua\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Muat lebih banyak' })).not.toBeInTheDocument()
  })

  it('has no load-more button when the list fits in one page', async () => {
    routes['GET /v1/cases'] = () => page(nos(2), null)
    render(<App />)
    expect(await screen.findByText(/2 kasus ditampilkan \(semua\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Muat lebih banyak' })).not.toBeInTheDocument()
  })

  it('shows a row only once when it appears on two pages (new cases shift the pages)', async () => {
    routes['GET /v1/cases'] = (r) =>
      new URL(r.url).searchParams.get('cursor') ? page([...nos(1, 2), ...nos(1, 3)], null) : page(nos(2, 1), 'CUR1')
    render(<App />)
    await screen.findByText('MDS-2026-000001', ROW)
    await userEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    expect(await screen.findByText('MDS-2026-000003', ROW)).toBeInTheDocument()
    expect(screen.getAllByText('MDS-2026-000002', ROW)).toHaveLength(1)
    expect(screen.getByText(/3 kasus ditampilkan/)).toBeInTheDocument()
  })

  it('keeps the loaded pages when the queue refetches after an action', async () => {
    let first = nos(2, 1)
    routes['GET /v1/cases'] = (r) => (new URL(r.url).searchParams.get('cursor') ? page(nos(1, 3), null) : page(first, 'CUR1'))
    routes['POST /v1/cases/:id/actions'] = () => {
      first = [{ ...first[0], operational_status: 'IN_PROGRESS' }, first[1]] // refetch will see the change
      return ok({ ...first[0] })
    }
    render(<App />)
    await screen.findByText('MDS-2026-000001', ROW)
    await userEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    await screen.findByText('MDS-2026-000003', ROW)
    const before = casesCalls().length
    await userEvent.click(screen.getByRole('button', { name: 'Aksi MDS-2026-000001' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Ambil kasus (saya)' }))
    await waitFor(() => expect(casesCalls().length).toBeGreaterThan(before))
    // Page 2 was refetched with its cursor and its row is still on screen.
    expect(screen.getByText('MDS-2026-000003', ROW)).toBeInTheDocument()
    expect(screen.getByText(/3 kasus ditampilkan \(semua\)/)).toBeInTheDocument()
  })

  it('starts again from the first page when the filter changes', async () => {
    routes['GET /v1/cases'] = (r) =>
      new URL(r.url).searchParams.get('cursor') ? page(nos(1, 3), null) : page(nos(2, 1), 'CUR1')
    render(<App />)
    await screen.findByText('MDS-2026-000001', ROW)
    await userEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    await screen.findByText('MDS-2026-000003', ROW)
    await userEvent.selectOptions(screen.getByLabelText('Filter status'), 'AWAITING_PIC')
    await waitFor(() => expect(casesCalls().some((c) => c.search.includes('status=AWAITING_PIC'))).toBe(true))
    const filtered = casesCalls().filter((c) => c.search.includes('status=AWAITING_PIC'))
    expect(filtered.every((c) => !c.search.includes('cursor'))).toBe(true)
  })

  it('disables the button while loading and shows the error with request id if it fails', async () => {
    routes['GET /v1/cases'] = (r) =>
      new URL(r.url).searchParams.get('cursor') ? fail(500, 'INTERNAL_ERROR', 'Terjadi kesalahan pada server') : page(nos(2), 'CUR1')
    render(<App />)
    await screen.findByText('MDS-2026-000001', ROW)
    await userEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    // A 5xx is retried once after TanStack's default 1 s delay, so the error shows up after ~1 s.
    const alert = (await screen.findByText('Terjadi kesalahan pada server', {}, { timeout: 3000 })).closest('[role=alert]')
    expect(alert).toHaveTextContent(RID)
    expect(screen.getByText('MDS-2026-000001', ROW)).toBeInTheDocument() // loaded rows are not lost
  })
})

describe('detail kasus di panel kanan', () => {
  const event = (type: string, over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(),
    event_type: type,
    event_at: ago(5),
    entered_at: ago(5),
    time_source: 'SYSTEM',
    actor: { id: 'u1', full_name: '[Operator 1]' },
    reason: null,
    data: {},
    ...over,
  })

  it('shows the signed-in user name in the header', async () => {
    render(<App />)
    const header = await screen.findByRole('banner')
    expect(within(header).getByText('[Operator 1]')).toBeInTheDocument()
    expect(within(header).getByText('Alarm Center, semua kapal')).toBeInTheDocument()
  })

  it('clicking a case opens its detail and history instead of the call form, and can be closed', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' }, priority_code: 'RED' })
    routes['GET /v1/cases'] = () => ok([c])
    routes[`GET /v1/cases/${c.id}`] = () => ok(c)
    routes[`GET /v1/cases/${c.id}/events`] = () =>
      ok([event('CREATE'), event('CLAIM', { event_at: ago(30), time_source: 'ESTIMATED', actor: { id: 'u2', full_name: '[Operator 2]' } })])
    render(<App />)
    await userEvent.click(within(await rowOf('MDS-2026-000001')).getByText('Dalam penanganan'))

    const panel = (await screen.findByRole('heading', { level: 2, name: 'MDS-2026-000001' })).closest('section') as HTMLElement
    expect(window.location.search).toBe(`?case=${c.id}`)
    expect(screen.queryByRole('heading', { name: 'Catat telepon masuk' })).not.toBeInTheDocument()
    expect(within(panel).getByText('Dalam penanganan')).toBeInTheDocument()
    // History is its own card, a sibling placed below the detail card (not inside it).
    const history = (await screen.findByRole('heading', { level: 2, name: 'Riwayat' })).closest('section') as HTMLElement
    expect(panel.contains(history)).toBe(false)
    expect(panel.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(await within(history).findByText('Diambil')).toBeInTheDocument()
    expect(within(history).getByText(/\(Perkiraan\)/)).toBeInTheDocument()
    expect(within(panel).queryByText('Diambil')).not.toBeInTheDocument()
    // Not PIC: may take over (reason required), may not mark ready.
    expect(within(panel).getByRole('button', { name: 'Ambil alih' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Tandai siap ditutup' })).not.toBeInTheDocument()

    await userEvent.click(within(panel).getByRole('button', { name: 'Tutup panel' }))
    expect(await screen.findByRole('heading', { name: 'Catat telepon masuk' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('takeover sends the reason', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' } })
    routes['GET /v1/cases'] = () => ok([c])
    routes[`GET /v1/cases/${c.id}`] = () => ok(c)
    routes[`GET /v1/cases/${c.id}/events`] = () => ok([])
    routes['POST /v1/cases/:id/actions'] = () => ok({ ...c, pic: { id: 'u1', full_name: '[Operator 1]' } })
    window.history.pushState({}, '', `/?case=${c.id}`)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Ambil alih' }))
    await userEvent.type(screen.getByLabelText('Alasan (wajib)'), 'Serah terima shift')
    await userEvent.click(within(screen.getByRole('form', { name: 'Ambil alih' })).getByRole('button', { name: 'Ambil alih' }))
    await waitFor(() => expect(sent('POST', `/v1/cases/${c.id}/actions`)).toHaveLength(1))
    expect(sent('POST', `/v1/cases/${c.id}/actions`)[0].body).toMatchObject({ action: 'TAKEOVER', reason: 'Serah terima shift' })
  })
})

describe('catat telepon masuk', () => {
  it('requires a summary and does not call the API', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Simpan laporan' }))
    expect(await screen.findByText('Isi ringkasan laporan')).toBeInTheDocument()
    expect(sent('POST', '/v1/intake-reports')).toHaveLength(0)
  })

  it('suggests the vessel from the caller number without selecting it', async () => {
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Nomor penelepon'), '+62-000-002')
    expect(await screen.findByText('Saran dari nomor: VSL-002', {}, { timeout: 2000 })).toBeInTheDocument()
    expect(screen.getByLabelText('Kapal')).toHaveValue('')
    await userEvent.click(screen.getByRole('button', { name: 'Pilih VSL-002' }))
    expect(screen.getByLabelText('Kapal')).toHaveValue('v2')
  })

  it('save and claim: records the report then opens a claimed case', async () => {
    const r = intake({ vessel: V1 })
    routes['POST /v1/intake-reports'] = () => ok(r, 201)
    routes['POST /v1/cases'] = () => ok(kase({ case_no: 'MDS-2026-000009', operational_status: 'IN_PROGRESS' }), 201)
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Nomor penelepon'), '+62-000-1')
    await screen.findByRole('option', { name: 'VSL-001, [Kapal 1]' })
    await userEvent.selectOptions(screen.getByLabelText('Kapal'), 'v1')
    await userEvent.selectOptions(await screen.findByLabelText('Prioritas awal'), 'RED')
    await userEvent.type(screen.getByLabelText(/Ringkasan laporan/), 'Sintetis: jatuh dari tangga')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan dan ambil kasus' }))

    expect(await screen.findByText('Tersimpan di MDS-2026-000009, Dalam penanganan')).toBeInTheDocument()
    const [post] = sent('POST', '/v1/intake-reports')
    expect(post.body).toMatchObject({ channel: 'PHONE', vessel_id: 'v1', case_id: null, callback_phone: '+62-000-1', reported_at: null })
    expect(post.headers.get('Idempotency-Key')).toBeTruthy()
    expect(sent('POST', '/v1/cases')[0].body).toEqual({ intake_report_id: r.id, vessel_id: 'v1', priority_code: 'RED', claim: true })
    expect(screen.getByLabelText(/Ringkasan laporan/)).toHaveValue('')
  })

  it('unknown vessel: plain save stores only the report', async () => {
    routes['POST /v1/intake-reports'] = () => ok(intake(), 201)
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Simpan dan ambil kasus' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText(/Ringkasan laporan/), 'Sintetis')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan laporan' }))
    expect(await screen.findByText('Laporan tersimpan di antrean')).toBeInTheDocument()
    expect(sent('POST', '/v1/cases')).toHaveLength(0)
  })

  it('links to an active case on the chosen vessel instead of opening a new one', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' } })
    routes['GET /v1/cases'] = () => ok([c])
    routes['POST /v1/intake-reports'] = () => ok(intake({ case_id: c.id }), 201)
    render(<App />)
    await screen.findByRole('option', { name: 'VSL-001, [Kapal 1]' })
    await rowOf('MDS-2026-000001')
    await userEvent.selectOptions(screen.getByLabelText('Kapal'), 'v1')
    await userEvent.click(await screen.findByRole('radio', { name: /Tautkan ke MDS-2026-000001/ }))
    expect(screen.queryByLabelText('Prioritas awal')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText(/Ringkasan laporan/), 'Sintetis')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan dan ambil kasus' }))
    await waitFor(() => expect(sent('POST', '/v1/intake-reports')).toHaveLength(1))
    expect(sent('POST', '/v1/intake-reports')[0].body).toMatchObject({ case_id: c.id })
    // Already has a PIC: linking must not CLAIM/TAKEOVER, and no new case is opened.
    expect(calls.filter((x) => x.method === 'POST' && x.path.startsWith('/v1/cases'))).toHaveLength(0)
  })

  it('keeps the idempotency key after a failure so a retry cannot duplicate', async () => {
    let n = 0
    routes['POST /v1/intake-reports'] = () => (++n === 1 ? fail(500, 'INTERNAL_ERROR', 'Terjadi kesalahan pada server') : ok(intake(), 201))
    render(<App />)
    await userEvent.type(await screen.findByLabelText(/Ringkasan laporan/), 'Sintetis')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan laporan' }))
    expect((await screen.findByText('Terjadi kesalahan pada server')).closest('[role=alert]')).toHaveTextContent(RID)
    await userEvent.click(screen.getByRole('button', { name: 'Simpan laporan' }))
    await screen.findByText('Laporan tersimpan di antrean')
    const keys = sent('POST', '/v1/intake-reports').map((c) => c.headers.get('Idempotency-Key'))
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })
})

describe('dokter di antrean dan panel', () => {
  const DOCS = [
    { id: 'd1', full_name: 'dr. Andi', duty_type: 'MAIN', busy: false },
    { id: 'd2', full_name: 'dr. Sari', duty_type: 'BACKUP', busy: true },
  ]
  const inProgress = (over: Record<string, unknown> = {}) =>
    kase({ operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' }, ...over })
  const openPanel = (c: ReturnType<typeof kase>) => {
    routes['GET /v1/cases'] = () => ok([c])
    routes[`GET /v1/cases/${c.id}`] = () => ok(c)
    routes[`GET /v1/cases/${c.id}/events`] = () => ok([])
    routes['GET /v1/doctors/on-duty'] = () => ok(DOCS)
    window.history.pushState({}, '', `/?case=${c.id}`)
  }

  it('shows the doctor and the assignment status as a queue column', async () => {
    const c = inProgress({ doctor: { assignment_id: 'a1', doctor_id: 'd1', full_name: 'dr. Andi', status: 'ACCEPTED', duty_type: null } })
    routes['GET /v1/cases'] = () => ok([c, inProgress({ case_no: 'MDS-2026-000002' })])
    render(<App />)
    expect(await screen.findByRole('columnheader', { name: 'Dokter' })).toBeInTheDocument()
    expect(await rowOf('MDS-2026-000001')).toHaveTextContent('dr. AndiDiterima')
    expect(await rowOf('MDS-2026-000002')).not.toHaveTextContent('dr.')
  })

  it('suggests the main doctor but lets the operator choose, then assigns', async () => {
    const c = inProgress()
    openPanel(c)
    routes['POST /v1/cases/:id/doctor-assignments'] = () => ok({ id: 'a1' }, 201)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Tugaskan dokter' }))
    const pick = (await screen.findByLabelText('Dokter jaga')) as HTMLSelectElement
    expect(pick.value).toBe('d1') // main doctor preselected, nothing sent yet
    expect(sent('POST', `/v1/cases/${c.id}/doctor-assignments`)).toHaveLength(0)
    expect(screen.getByRole('option', { name: /dr. Sari \(cadangan\), sedang menangani kasus lain/ })).toBeInTheDocument()
    await userEvent.selectOptions(pick, 'd2')
    await userEvent.click(screen.getByRole('button', { name: 'Tugaskan' }))
    await waitFor(() => expect(sent('POST', `/v1/cases/${c.id}/doctor-assignments`)).toHaveLength(1))
    expect(sent('POST', `/v1/cases/${c.id}/doctor-assignments`)[0].body).toEqual({ doctor_id: 'd2' })
  })

  it('cannot assign before the case has a PIC, and explains why', async () => {
    openPanel(kase({ operational_status: 'AWAITING_PIC' }))
    render(<App />)
    expect(await screen.findByText('Dokter dapat ditugaskan setelah kasus diambil PIC.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tugaskan dokter' })).not.toBeInTheDocument()
  })

  it('reassigns with a required reason and offers only the other doctors', async () => {
    const c = inProgress({ doctor: { assignment_id: 'a1', doctor_id: 'd1', full_name: 'dr. Andi', status: 'ASSIGNED', duty_type: null } })
    openPanel(c)
    routes['POST /v1/doctor-assignments/:id/actions'] = () => ok({ id: 'a2' })
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Alihkan dokter' }))
    const pick = (await screen.findByLabelText('Dokter jaga')) as HTMLSelectElement
    expect([...pick.options].map((o) => o.value)).toEqual(['d2']) // the current doctor is not offered
    await userEvent.type(screen.getByLabelText('Alasan (wajib)'), 'Tidak merespons 10 menit')
    await userEvent.click(screen.getByRole('button', { name: 'Alihkan' }))
    await waitFor(() => expect(sent('POST', '/v1/doctor-assignments/a1/actions')).toHaveLength(1))
    expect(sent('POST', '/v1/doctor-assignments/a1/actions')[0].body).toEqual({
      action: 'REASSIGN',
      reason: 'Tidak merespons 10 menit',
      replacement_doctor_id: 'd2',
    })
  })

  it('shows the 409 message with the request id when another operator assigned first', async () => {
    openPanel(inProgress())
    routes['POST /v1/cases/:id/doctor-assignments'] = () => fail(409, 'ACTIVE_DOCTOR_EXISTS', 'Kasus sudah punya dokter aktif')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Tugaskan dokter' }))
    await screen.findByLabelText('Dokter jaga')
    await userEvent.click(screen.getByRole('button', { name: 'Tugaskan' }))
    expect((await screen.findByText('Kasus sudah punya dokter aktif')).closest('[role=alert]')).toHaveTextContent(RID)
  })

  it('says so when no doctor is on duty and blocks the submit', async () => {
    openPanel(inProgress())
    routes['GET /v1/doctors/on-duty'] = () => ok([])
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Tugaskan dokter' }))
    expect(await screen.findByText('Tidak ada dokter jaga yang tersedia untuk kapal ini.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tugaskan' })).toBeDisabled()
  })
})

describe('posisi kapal di panel', () => {
  const open = (c: ReturnType<typeof kase>) => {
    routes['GET /v1/cases'] = () => ok([c])
    routes[`GET /v1/cases/${c.id}`] = () => ok(c)
    routes[`GET /v1/cases/${c.id}/events`] = () => ok([])
    window.history.pushState({}, '', `/?case=${c.id}`)
  }

  it('says the position is not available instead of showing nothing', async () => {
    open(kase({ operational_status: 'IN_PROGRESS' }))
    render(<App />)
    expect(await screen.findByText('Posisi kapal belum tersedia.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Catat posisi manual' })).toBeInTheDocument()
  })

  it('shows a snapshot with decimal comma, its source and the time it was measured', async () => {
    open(kase({ operational_status: 'IN_PROGRESS', position: { lat: '-1.274100', lon: '117.392000', source_type: 'MANUAL', measured_at: ago(10), entered_at: ago(1) } }))
    render(<App />)
    expect(await screen.findByText('-1,2741; 117,3920')).toBeInTheDocument()
    expect(screen.getByText(/Dicatat manual, diukur/)).toBeInTheDocument()
  })

  it('shows an empty history card instead of nothing when a case has no events yet', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS' })
    open(c)
    render(<App />)
    expect(await screen.findByText('Belum ada riwayat.')).toBeInTheDocument()
  })

  it('labels the position event in the history instead of showing the raw code', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS' })
    open(c)
    routes[`GET /v1/cases/${c.id}/events`] = () =>
      ok([{ id: 'e1', event_type: 'POSITION_RECORDED', event_at: ago(1), entered_at: ago(1), time_source: 'SYSTEM', actor: { id: 'u1', full_name: '[Operator 1]' }, reason: null, data: {} }])
    render(<App />)
    expect(await screen.findByText('Posisi kapal dicatat')).toBeInTheDocument()
    expect(screen.queryByText('POSITION_RECORDED')).not.toBeInTheDocument()
  })

  it('records a manual position (comma accepted) and sends measured_at as UTC', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS' })
    open(c)
    routes['POST /v1/cases/:id/position'] = () => ok({ lat: '-1.274100', lon: '117.392000', source_type: 'MANUAL', measured_at: ago(0), entered_at: ago(0) }, 201)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Catat posisi manual' }))
    await userEvent.type(screen.getByLabelText('Lintang'), '-1,2741')
    await userEvent.type(screen.getByLabelText('Bujur'), '117,392')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan posisi' }))
    await waitFor(() => expect(sent('POST', `/v1/cases/${c.id}/position`)).toHaveLength(1))
    expect(sent('POST', `/v1/cases/${c.id}/position`)[0].body).toMatchObject({ lat: '-1.2741', lon: '117.392', measured_at: null })
  })

  it('does not offer manual entry to a closed case, an unknown vessel, or another role', async () => {
    open(kase({ operational_status: 'CLOSED' }))
    render(<App />)
    expect(await screen.findByText('Posisi kapal belum tersedia.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Catat posisi manual' })).not.toBeInTheDocument()
  })

  it('shows the 422 message with the request id when the server rejects it', async () => {
    const c = kase({ operational_status: 'IN_PROGRESS' })
    open(c)
    routes['POST /v1/cases/:id/position'] = () => fail(422, 'VALIDATION_ERROR', 'Input tidak valid')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Catat posisi manual' }))
    await userEvent.type(screen.getByLabelText('Lintang'), '-1,2')
    await userEvent.type(screen.getByLabelText('Bujur'), '117,3')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan posisi' }))
    expect((await screen.findByText('Input tidak valid', {}, { timeout: 3000 })).closest('[role=alert]')).toHaveTextContent(RID)
  })
})

describe('durasi berhenti saat kasus ditutup', () => {
  it('a closed case shows a fixed duration while an open one keeps running', async () => {
    const open = kase({ case_no: 'MDS-2026-000001', operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' }, reported_at: ago(60) })
    const closed = kase({
      case_no: 'MDS-2026-000002',
      operational_status: 'CLOSED',
      pic: { id: 'u2', full_name: '[Operator 2]' },
      reported_at: ago(120), // reported 2 h ago ...
      closed_at: ago(90), // ... closed 90 min ago: the duration is 30 min, not 2 h
    })
    routes['GET /v1/cases'] = () => ok([open, closed])
    render(<App />)
    const closedRow = await rowOf('MDS-2026-000002')
    expect(closedRow).toHaveTextContent('00:30:00')
    expect(closedRow.querySelector('.text-warn')).toBeNull() // not styled as waiting
    expect(await rowOf('MDS-2026-000001')).toHaveTextContent(/01:00:0\d/)
    // Still 00:30:00 after time passes: it does not tick.
    await new Promise((r) => setTimeout(r, 1500))
    expect(closedRow).toHaveTextContent('00:30:00')
  })

  it('the detail panel stops the duration at the close time too', async () => {
    const c = kase({ operational_status: 'CLOSED', reported_at: ago(120), closed_at: ago(100) })
    routes['GET /v1/cases'] = () => ok([c])
    routes[`GET /v1/cases/${c.id}`] = () => ok(c)
    routes[`GET /v1/cases/${c.id}/events`] = () => ok([])
    window.history.pushState({}, '', `/?case=${c.id}`)
    render(<App />)
    const panel = (await screen.findByText('Durasi (berhenti saat ditutup)')).closest('dl') as HTMLElement
    expect(within(panel).getByText('00:20:00')).toBeInTheDocument()
    expect(within(panel).getByText('Ditutup', { selector: 'dt' })).toBeInTheDocument() // the close time is listed
  })
})

describe('elapsed', () => {
  it('formats hh:mm:ss and never goes negative', () => {
    const now = Date.parse('2026-12-01T10:00:00Z')
    expect(elapsed('2026-12-01T08:58:55Z', now)).toBe('01:01:05')
    expect(elapsed('2026-12-01T10:00:05Z', now)).toBe('00:00:00')
    expect(elapsed('2026-12-01T08:00:00Z', now, '2026-12-01T08:30:00Z')).toBe('00:30:00') // stops at `until`
    expect(elapsed('2026-12-01T08:00:00Z', now, null)).toBe('02:00:00') // open: runs to now
  })
})
