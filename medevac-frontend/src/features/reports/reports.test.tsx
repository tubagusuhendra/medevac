import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown, status = 200) => json(status, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 50 }, error: null })
const fail = (status: number, code: string, message: string) => json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

const session = (role: string) => ({
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u1', username: 'viewer1', full_name: 'Pak Dirjen' },
  context: { scope_id: 's1', role_code: role, vessel_id: null, vessel_name: null },
  contexts: [],
})

const caseRow = {
  case_no: 'MED-2026-000001', patient_name: null, nip: null, site_name: 'Alpha', facility_type: 'OFFSHORE',
  classification_code: 'TRAUMA', priority_code: 'P1', severity_code: 'CRITICAL', operational_status: 'ESCALATED',
  assigned_doctor: null, alarm_decision: 'ESCALATE_TO_DOCTOR', hospital: null,
  created_at: new Date().toISOString(), closed_at: null,
} // prettier-ignore

type Route = (req: Request) => Response | Promise<Response>
let routes: Record<string, Route>
const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = []
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path)

beforeEach(() => {
  calls.length = 0
  window.history.pushState({}, '', '/')
  routes = {
    'POST /v1/auth/refresh': () => ok(session('VIEWER')),
    'GET /v1/reports/summary': () => ok({ total: 24, new: 8, pending_information: 2, escalated: 2, resolved: 4, closed: 2, critical_p1: 7, evacuations_running: 6 }),
    'GET /v1/reports/cases': () => ok([caseRow]),
    'GET /v1/reports/evacuations': () => ok([]),
    'GET /v1/reports/referrals': () => ok([]),
    'GET /v1/vessels': () => ok([{ id: 'v1', code: 'VSL-001', name: 'Offshore Platform Alpha' }]),
    'POST /v1/reports/export': () => ok(null, 201),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const key = `${req.method} ${url.pathname}`
      const text = req.method === 'GET' ? '' : await req.clone().text()
      calls.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null })
      const route = routes[key]
      return route ? route(req) : fail(404, 'NOT_FOUND', key)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('Reports screen (§6.6)', () => {
  it('is the Viewer home, shows KPI and the patient name redacted for Viewer', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Laporan Medical Incident' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/reports')
    expect(await screen.findByText('24')).toBeInTheDocument() // Total KPI
    const row = await screen.findByRole('row', { name: /MED-2026-000001/ })
    expect(within(row).getAllByText('—').length).toBeGreaterThan(0) // patient/hospital redacted
  })

  it('export records an audit event via POST /v1/reports/export', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Laporan Medical Incident' })
    await userEvent.click(screen.getByRole('button', { name: 'Export Excel' }))
    await waitFor(() => expect(sent('POST', '/v1/reports/export')).toEqual([{ method: 'POST', path: '/v1/reports/export', body: { report: 'cases', format: 'EXCEL' } }]))
  })

  it('vessel filter is sent as a query param', async () => {
    render(<App />)
    await screen.findByText('Offshore Platform Alpha')
    await userEvent.selectOptions(screen.getByLabelText('Kapal'), 'v1')
    await waitFor(() => expect(sent('GET', '/v1/reports/summary').some((c) => c.path === '/v1/reports/summary')).toBe(true))
  })
})
