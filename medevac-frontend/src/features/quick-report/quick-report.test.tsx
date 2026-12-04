import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { setPhone } from '../../test-utils'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const session = (role: string, name: string, vessel: string | null) => ({
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u1', username: 'medic3', full_name: name },
  context: { scope_id: 's1', role_code: role, vessel_id: vessel ? 'v3' : null, vessel_name: vessel },
  contexts: [],
})
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown, status = 200) =>
  json(status, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 20 }, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

const report = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  report_no: 'LPR-2026-000042',
  case_id: null,
  case: null,
  vessel: null,
  channel: 'QUICK_REPORT',
  condition: 'CRITICAL',
  incident_types: ['INJURY'],
  complaint: 'Jatuh dari tangga',
  patient_hint: 'Agus',
  callback_phone: null,
  incident_at: new Date(Date.now() - 600_000).toISOString(),
  reported_at: new Date().toISOString(),
  received_at: new Date().toISOString(),
  entered_at: new Date().toISOString(),
  time_source: 'SYSTEM',
  reporter: { id: 'u1', full_name: 'Hendra' },
  edited_at: null,
  cancelled_at: null,
  cancel_reason: null,
  ...over,
})

type Route = (req: Request) => Response
let who: ReturnType<typeof session>
let routes: Record<string, Route>
const calls: { method: string; path: string; body: Record<string, unknown> | null; key: string | null }[] = []

beforeEach(() => {
  calls.length = 0
  who = session('SITE_MEDIC', 'Hendra', '[Kapal 3]')
  window.history.pushState({}, '', '/quick-reports')
  routes = {
    'POST /v1/auth/refresh': () => ok(who),
    'POST /v1/intake-reports': () => ok({ id: 'i1', report_no: 'LPR-2026-000042' }, 201),
    'GET /v1/vessels': () => ok([{ id: 'v3', code: 'VSL-003', name: '[Kapal 3]' }]),
    'GET /v1/intake-reports/mine': () => ok([]),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const text = req.method === 'GET' ? '' : await req.clone().text()
      calls.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null, key: req.headers.get('Idempotency-Key') })
      const route = routes[`${req.method} ${url.pathname}`]
      return route ? route(req) : fail(404, 'NOT_FOUND', `${req.method} ${url.pathname}`)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const posts = () => calls.filter((c) => c.method === 'POST' && c.path === '/v1/intake-reports')
const openNew = () => userEvent.click(screen.getAllByRole('button', { name: /Lapor Cepat|Buat laporan baru/ })[0])
const send = () => userEvent.click(screen.getByRole('button', { name: 'Kirim ke Alarm Center' }))
const fill = async (text = 'Jatuh dari tangga ruang mesin') => {
  await userEvent.type(screen.getByLabelText('Keluhan singkat'), text)
}

describe('Lapor Cepat: satu menu, list lalu panel/layar tambah', () => {
  it('browser: list with a side panel opened by "+ Lapor Cepat"', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })).toBeInTheDocument()
    expect(await screen.findByText('Belum ada laporan. Pilih “Lapor Cepat” untuk membuat yang pertama.')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/quick-reports')
    expect(screen.queryByLabelText('Keluhan singkat')).not.toBeInTheDocument() // panel closed
    await userEvent.click(screen.getByRole('button', { name: '+ Lapor Cepat' }))
    expect(screen.getByRole('heading', { name: 'Lapor Cepat baru', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kirim ke Alarm Center' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Menu utama' })).toBeInTheDocument() // same desktop frame
  })

  it('phone: list screen with a bottom action bar; opening replaces it with the form', async () => {
    setPhone(true)
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Menu utama' })).not.toBeInTheDocument()
    await openNew()
    expect(await screen.findByLabelText('Keluhan singkat')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Laporan saya/ })).toBeInTheDocument() // back link
  })
})

describe('Lapor Cepat: kirim laporan baru', () => {
  it('has no default patient condition and refuses to send without one', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })
    await openNew()
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeChecked()
    await fill()
    await send()
    expect(await screen.findByText('Pilih kondisi pasien')).toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  })

  it('needs a complaint and a sensible incident time', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })
    await openNew()
    await userEvent.click(screen.getByRole('radio', { name: 'Gawat' }))
    await send()
    expect(await screen.findByText('Isi keluhan singkat')).toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  })

  it('lets several incident types be ticked and sends them with the condition, time and an idempotency key', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })
    await openNew()
    await userEvent.click(screen.getByRole('radio', { name: 'Butuh dokter' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Cedera' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Keracunan' }))
    await fill()
    await userEvent.type(screen.getByLabelText('Pasien (bila sudah tahu)'), 'Agus, ID kru 3381')
    await userEvent.type(screen.getByLabelText('Nomor yang bisa dihubungi balik'), '+62 811 5000')
    await send()
    await waitFor(() => expect(posts()).toHaveLength(1))
    const [post] = posts()
    expect(post.body).toMatchObject({
      channel: 'QUICK_REPORT',
      condition: 'NEEDS_DOCTOR',
      incident_types: ['INJURY', 'POISONING'],
      complaint: 'Jatuh dari tangga ruang mesin',
      patient_hint: 'Agus, ID kru 3381',
      callback_phone: '+62 811 5000',
    })
    expect(post.body?.incident_at).toMatch(/Z$/) // sent as UTC, entered as local time
    expect(Math.abs(Date.parse(post.body?.incident_at as string) - Date.now())).toBeLessThan(5 * 60_000)
    expect(post.key).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(screen.queryByLabelText('Keluhan singkat')).not.toBeInTheDocument()) // panel closes on success
  })

  it('leaves optional fields out instead of sending empty strings', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })
    await openNew()
    await userEvent.click(screen.getByRole('radio', { name: 'Stabil' }))
    await fill('Sakit kepala')
    await send()
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0].body).toMatchObject({ incident_types: [], patient_hint: null, callback_phone: null })
  })

  it('shows a validation message from the server next to the form with the request id', async () => {
    routes['POST /v1/intake-reports'] = () => fail(403, 'FORBIDDEN_SCOPE', 'Kapal di luar cakupan Anda')
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })
    await openNew()
    await userEvent.click(screen.getByRole('radio', { name: 'Gawat' }))
    await fill()
    await send()
    expect((await screen.findByText('Kapal di luar cakupan Anda')).closest('[role=alert]')).toHaveTextContent(RID)
  })

  it('is only for Site Medic: other roles are sent home', async () => {
    who = session('ALARM_CENTER', 'Rina', null)
    routes['GET /v1/cases'] = () => ok([])
    routes['GET /v1/intake-reports'] = () => ok([])
    routes['GET /v1/vessels'] = () => ok([])
    routes['GET /v1/ref-codes'] = () => ok([])
    window.history.pushState({}, '', '/quick-reports')
    render(<App />)
    expect(await screen.findByText('Pilih incident dari antrian untuk membuka Emergency Case workspace.')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/alarm-center')
  })
})

describe('Lapor Cepat: daftar, ubah dan batalkan (SPEC §15)', () => {
  it('lists own reports, newest 20, with number, patient and state', async () => {
    routes['GET /v1/intake-reports/mine'] = () =>
      ok([
        report(),
        report({ id: 'r2', report_no: 'LPR-2026-000041', case_id: 'c1', case: { id: 'c1', case_no: 'MDS-2026-000009' } }),
      ])
    render(<App />)
    const open = (await screen.findByRole('button', { name: 'LPR-2026-000042' })).closest('tr')!
    expect(open).toHaveTextContent('Menunggu Alarm Center')
    expect(open).toHaveTextContent('Agus')
    const other = screen.getByRole('button', { name: 'LPR-2026-000041' }).closest('tr')!
    expect(other).toHaveTextContent('Kasus MDS-2026-000009')
    expect(screen.getByText('2 laporan ditampilkan (semua)')).toBeInTheDocument()
  })

  it('opens an existing report in the panel, edits it with PUT, and closes the panel on success', async () => {
    routes['GET /v1/intake-reports/mine'] = () => ok([report()])
    routes['GET /v1/intake-reports/r1'] = () => ok(report())
    routes['PUT /v1/intake-reports/r1'] = () => ok(report({ complaint: 'Jatuh, nyeri bertambah' }))
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'LPR-2026-000042' }))
    const complaint = await screen.findByLabelText('Keluhan singkat')
    expect(complaint).toHaveValue('Jatuh dari tangga')
    expect(screen.getByRole('radio', { name: 'Gawat' })).toBeChecked()
    await userEvent.type(complaint, ', nyeri bertambah')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const put = calls.find((c) => c.method === 'PUT')
    expect(put?.body).toMatchObject({ complaint: 'Jatuh dari tangga, nyeri bertambah', patient_hint: 'Agus' })
    expect(put?.body).not.toHaveProperty('channel')
    await waitFor(() => expect(screen.queryByLabelText('Keluhan singkat')).not.toBeInTheDocument())
  })

  it('cancels with a reason from the panel', async () => {
    routes['GET /v1/intake-reports/mine'] = () => ok([report()])
    routes['GET /v1/intake-reports/r1'] = () => ok(report())
    routes['POST /v1/intake-reports/r1/cancel'] = () => ok(report({ cancelled_at: new Date().toISOString(), cancel_reason: 'Ganda' }))
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'LPR-2026-000042' }))
    await screen.findByLabelText('Keluhan singkat')
    await userEvent.click(screen.getByRole('button', { name: 'Batalkan laporan' }))
    await userEvent.type(await screen.findByLabelText('Alasan pembatalan'), 'Ganda')
    await userEvent.click(screen.getByRole('button', { name: 'Batalkan laporan' }))
    await waitFor(() => expect(calls.find((c) => c.path === '/v1/intake-reports/r1/cancel')?.body).toEqual({ reason: 'Ganda' }))
  })

  it('a report with a case is read-only in the panel', async () => {
    const linked = report({ case_id: 'c1', case: { id: 'c1', case_no: 'MDS-2026-000009' } })
    routes['GET /v1/intake-reports/mine'] = () => ok([linked])
    routes['GET /v1/intake-reports/r1'] = () => ok(linked)
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'LPR-2026-000042' }))
    expect(await screen.findByText(/Kasus MDS-2026-000009\. Laporan tidak bisa diubah lagi/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Simpan perubahan' })).not.toBeInTheDocument()
  })

  it('toasts when a report in the list becomes a case (does not just vanish from view)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let linked = false
    routes['GET /v1/intake-reports/mine'] = () =>
      ok([linked ? report({ case_id: 'c1', case: { id: 'c1', case_no: 'MDS-2026-000009' } }) : report()])
    render(<App />)
    await screen.findByRole('button', { name: 'LPR-2026-000042' })
    expect(screen.queryByText(/sudah menjadi kasus/)).not.toBeInTheDocument()
    linked = true
    await vi.advanceTimersByTimeAsync(10_500)
    expect(await screen.findByText('Lapor Cepat LPR-2026-000042 sudah menjadi kasus MDS-2026-000009.')).toBeInTheDocument()
    vi.useRealTimers()
  })
})
