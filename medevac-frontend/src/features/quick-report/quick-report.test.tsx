import { render, screen, waitFor, within } from '@testing-library/react'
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
const ok = (data: unknown, status = 200) => json(status, { success: true, request_id: RID, data, meta: null, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

type Route = (req: Request) => Response
let who: ReturnType<typeof session>
let routes: Record<string, Route>
const calls: { method: string; path: string; body: Record<string, unknown> | null; key: string | null }[] = []

beforeEach(() => {
  calls.length = 0
  who = session('SITE_MEDIC', 'Hendra', '[Kapal 3]')
  window.history.pushState({}, '', '/')
  routes = {
    'POST /v1/auth/refresh': () => ok(who),
    'POST /v1/intake-reports': () => ok({ id: 'i1' }, 201),
    'GET /v1/vessels': () => ok([{ id: 'v3', code: 'VSL-003', name: '[Kapal 3]' }]),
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
const send = () => userEvent.click(screen.getByRole('button', { name: 'Kirim ke Alarm Center' }))
const fill = async (text = 'Jatuh dari tangga ruang mesin') => {
  await userEvent.type(screen.getByLabelText('Keluhan singkat'), text)
}

describe('Lapor Cepat: tampilan mengikuti ukuran layar, bukan peran', () => {
  it('in a browser (wide screen) it is a page inside the normal layout, with the side menu', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Menu utama' })
    expect(within(nav).getByRole('link', { name: /Kasus aktif/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kirim ke Alarm Center' })).toBeInTheDocument() // same form
    expect(window.location.pathname).toBe('/quick-report')
  })

  it('on a phone it is drawn as the phone screen: title bar, no side menu, a bottom action bar', async () => {
    setPhone(true)
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Menu utama' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keluar' })).toBeInTheDocument() // in the title bar
    expect(await screen.findByText('VSL-003 · [Kapal 3]')).toBeInTheDocument() // vessel line, as the mockup
    expect(screen.getByText('Hendra (Site Medic)')).toBeInTheDocument() // user on its own line, never cut off
  })

  it('switches frame when the window is resized and keeps what was typed', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
    await userEvent.click(screen.getByRole('radio', { name: 'Gawat' }))
    await fill('Nyeri dada')
    expect(screen.getByRole('navigation', { name: 'Menu utama' })).toBeInTheDocument()
    setPhone(true)
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Menu utama' })).not.toBeInTheDocument())
    expect(screen.getByLabelText('Keluhan singkat')).toHaveValue('Nyeri dada')
    expect(screen.getByRole('radio', { name: 'Gawat' })).toBeChecked()
  })
})

describe('Lapor Cepat (Site Medic)', () => {
  it('is the Site Medic home and shows the vessel in the header', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Lapor Cepat', level: 1 })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/quick-report')
    expect(await screen.findByText('VSL-003 · [Kapal 3]')).toBeInTheDocument() // browser: under the title
    expect(screen.getByText(/Assessment dan vital bisa dilengkapi/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kirim ke Alarm Center' })).toBeInTheDocument()
  })

  it('has no default patient condition and refuses to send without one', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeChecked()
    await fill()
    await send()
    expect(await screen.findByText('Pilih kondisi pasien')).toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  })

  it('needs a complaint and a sensible incident time', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
    await userEvent.click(screen.getByRole('radio', { name: 'Gawat' }))
    await send()
    expect(await screen.findByText('Isi keluhan singkat')).toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  })

  it('lets several incident types be ticked and sends them with the condition, time and an idempotency key', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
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
    expect(await screen.findByText('Laporan terkirim ke Alarm Center')).toBeInTheDocument()
  })

  it('leaves optional fields out instead of sending empty strings', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
    await userEvent.click(screen.getByRole('radio', { name: 'Stabil' }))
    await fill('Sakit kepala')
    await send()
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0].body).toMatchObject({ incident_types: [], patient_hint: null, callback_phone: null })
  })

  it('keeps the same idempotency key when sending again after a failure, so it cannot duplicate', async () => {
    let n = 0
    routes['POST /v1/intake-reports'] = () => (++n === 1 ? fail(500, 'INTERNAL_ERROR', 'Terjadi kesalahan pada server') : ok({ id: 'i1' }, 201))
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
    await userEvent.click(screen.getByRole('radio', { name: 'Gawat' }))
    await fill()
    await send()
    expect((await screen.findByText('Terjadi kesalahan pada server', {}, { timeout: 3000 })).closest('[role=alert]')).toHaveTextContent(RID)
    expect(screen.getByLabelText('Keluhan singkat')).toHaveValue('Jatuh dari tangga ruang mesin') // nothing typed is lost
    await send()
    expect(await screen.findByText('Laporan terkirim ke Alarm Center')).toBeInTheDocument()
    const keys = posts().map((p) => p.key)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })

  it('"Buat laporan baru" clears the form, shows no old condition and uses a new key', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
    await userEvent.click(screen.getByRole('radio', { name: 'Gawat' }))
    await fill()
    await send()
    await userEvent.click(await screen.findByRole('button', { name: 'Buat laporan baru' }))
    expect(screen.getByLabelText('Keluhan singkat')).toHaveValue('')
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeChecked()
    await userEvent.click(screen.getByRole('radio', { name: 'Stabil' }))
    await fill('Luka lecet')
    await send()
    await waitFor(() => expect(posts()).toHaveLength(2))
    expect(posts()[0].key).not.toBe(posts()[1].key)
  })

  it('shows a validation message from the server next to the form with the request id', async () => {
    routes['POST /v1/intake-reports'] = () => fail(403, 'FORBIDDEN_SCOPE', 'Kapal di luar cakupan Anda')
    render(<App />)
    await screen.findByRole('heading', { name: 'Lapor Cepat' })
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
    window.history.pushState({}, '', '/quick-report')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Antrean kasus' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
    expect(within(document.body).queryByRole('button', { name: 'Kirim ke Alarm Center' })).not.toBeInTheDocument()
  })
})
