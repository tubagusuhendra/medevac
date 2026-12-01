import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const doctor = {
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'd1', username: 'dokter.utama', full_name: '[Dokter Utama]' },
  context: { scope_id: 's1', role_code: 'DOCTOR', vessel_id: null, vessel_name: null },
  contexts: [],
}
const mine = (status: string, n = 1, over: Record<string, unknown> = {}) => ({
  assignment: { id: `a${n}`, case_id: `c${n}`, doctor_id: 'd1', status, previous_assignment_id: null, assigned_at: ago(5), responded_at: null, ended_at: null, reason: null, created_at: ago(5), ...over },
  case_no: `MDS-2026-00000${n}`,
  vessel_name: '[Kapal 3]',
  case_status: 'IN_PROGRESS',
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown) => json(200, { success: true, request_id: RID, data, meta: null, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

type Route = (req: Request) => Response
let routes: Record<string, Route>
const calls: { method: string; path: string; body: unknown }[] = []

beforeEach(() => {
  calls.length = 0
  window.history.pushState({}, '', '/')
  routes = { 'POST /v1/auth/refresh': () => ok(doctor), 'GET /v1/doctors/me/cases': () => ok([]) }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const text = req.method === 'GET' ? '' : await req.clone().text()
      calls.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null })
      const generic = url.pathname.replace(/\/v1\/doctor-assignments\/[^/]+\/actions$/, '/v1/doctor-assignments/:id/actions')
      const route = routes[`${req.method} ${url.pathname}`] ?? routes[`${req.method} ${generic}`]
      return route ? route(req) : fail(404, 'NOT_FOUND', `${req.method} ${url.pathname}`)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const sent = (path: string) => calls.filter((c) => c.method === 'POST' && c.path === path)

describe('kasus saya (dokter)', () => {
  it('opens on "Kasus saya" with an empty state instead of the placeholder', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Kasus saya', level: 1 })).toBeInTheDocument()
    expect(await screen.findByText('Belum ada kasus yang ditugaskan kepada Anda.')).toBeInTheDocument()
  })

  it('offers the next step per status and never skips one', async () => {
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('ASSIGNED', 1), mine('ACCEPTED', 2), mine('IN_CONSULTATION', 3)])
    render(<App />)
    const row = async (no: string) => (await screen.findByRole('button', { name: no })).closest('li') as HTMLElement
    expect(within(await row('MDS-2026-000001')).getByRole('button', { name: /Terima/ })).toBeInTheDocument()
    expect(within(await row('MDS-2026-000001')).getByRole('button', { name: /Tolak/ })).toBeInTheDocument()
    expect(within(await row('MDS-2026-000002')).getByRole('button', { name: /Mulai konsultasi/ })).toBeInTheDocument()
    expect(within(await row('MDS-2026-000002')).queryByRole('button', { name: /Tolak/ })).not.toBeInTheDocument()
    expect(within(await row('MDS-2026-000003')).getByRole('button', { name: /Selesai konsultasi/ })).toBeInTheDocument()
  })

  it('accepts a case', async () => {
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('ASSIGNED')])
    routes['POST /v1/doctor-assignments/:id/actions'] = () => ok({ id: 'a1' })
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Terima MDS-2026-000001' }))
    await waitFor(() => expect(sent('/v1/doctor-assignments/a1/actions')).toHaveLength(1))
    expect(sent('/v1/doctor-assignments/a1/actions')[0].body).toEqual({ action: 'ACCEPT', reason: null })
  })

  it('declining needs a reason, which is sent', async () => {
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('ASSIGNED')])
    routes['POST /v1/doctor-assignments/:id/actions'] = () => ok({ id: 'a1' })
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Tolak MDS-2026-000001' }))
    await userEvent.type(await screen.findByLabelText('Alasan menolak (wajib)'), 'Sedang konsultasi lain')
    await userEvent.click(screen.getByRole('button', { name: 'Tolak penugasan' }))
    await waitFor(() => expect(sent('/v1/doctor-assignments/a1/actions')).toHaveLength(1))
    expect(sent('/v1/doctor-assignments/a1/actions')[0].body).toEqual({ action: 'DECLINE', reason: 'Sedang konsultasi lain' })
  })

  it('shows the server message with the request id when the action is refused', async () => {
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('ASSIGNED')])
    routes['POST /v1/doctor-assignments/:id/actions'] = () => fail(422, 'INVALID_TRANSITION', 'Aksi ACCEPT tidak dapat dilakukan pada status REASSIGNED')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Terima MDS-2026-000001' }))
    expect((await screen.findByText(/tidak dapat dilakukan pada status REASSIGNED/, {}, { timeout: 3000 })).closest('[role=alert]')).toHaveTextContent(RID)
  })

  it('keeps finished and reassigned cases in a history list without actions', async () => {
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('COMPLETED', 1), mine('REASSIGNED', 2, { reason: 'Tidak merespons' })])
    render(<App />)
    const history = (await screen.findByRole('heading', { name: 'Riwayat' })).closest('section') as HTMLElement
    expect(within(history).getByText('Selesai')).toBeInTheDocument()
    expect(within(history).getByText('Alasan: Tidak merespons')).toBeInTheDocument()
    expect(within(history).queryByRole('button', { name: /Terima|Mulai|Selesai konsultasi|Tolak/ })).not.toBeInTheDocument()
  })

  it('opens the case in the panel without Alarm Center actions or position entry', async () => {
    const c = {
      id: 'c1', case_no: 'MDS-2026-000001', vessel: { id: 'v1', code: 'VSL-003', name: '[Kapal 3]' }, priority_code: null,
      operational_status: 'IN_PROGRESS', pic: { id: 'u2', full_name: '[Operator 2]' }, related_case_id: null, reported_at: ago(30),
      closed_at: null, position: null, doctor: null, created_at: ago(30), updated_at: ago(5),
    }
    routes['GET /v1/doctors/me/cases'] = () => ok([mine('ACCEPTED')])
    routes['GET /v1/cases/c1'] = () => ok(c)
    routes['GET /v1/cases/c1/events'] = () => ok([])
    routes['GET /v1/ref-codes'] = () => ok([])
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'MDS-2026-000001' }))
    const panel = (await screen.findByRole('heading', { level: 2, name: 'MDS-2026-000001' })).closest('section') as HTMLElement
    await within(panel).findByText('[Operator 2]')
    for (const name of ['Tandai siap ditutup', 'Ambil alih', 'Ubah prioritas', 'Catat posisi manual', 'Tugaskan dokter', 'Alihkan dokter']) {
      expect(within(panel).queryByRole('button', { name })).not.toBeInTheDocument()
    }
    // A doctor's panel must not claim "no doctor assigned" for their own case.
    expect(within(panel).getByText('Tidak ada dokter aktif pada kasus ini.')).toBeInTheDocument()
    expect(window.location.search).toBe('?case=c1')
  })
})
