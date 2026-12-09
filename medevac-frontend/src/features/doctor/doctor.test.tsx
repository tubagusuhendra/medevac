import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import type { CaseDetail } from '../cases/api'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const doctor = {
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'd1', username: 'dokter.utama', full_name: 'Dr. Andi Pratama' },
  context: { scope_id: 's3', role_code: 'DOCTOR', vessel_id: null, vessel_name: null },
  contexts: [],
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown, status = 200) => json(status, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 50 }, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

const detail = (over: Partial<CaseDetail> = {}): CaseDetail =>
  ({
    id: 'c1',
    case_no: 'MED-2026-000001',
    source: 'SITE_MEDIC',
    vessel: null,
    operational_status: 'NEW',
    workflow: 'ASSESSMENT',
    priority_code: 'P3',
    severity_code: 'OBSERVATION',
    classification_code: 'TRAUMA',
    evacuation_status: 'NOT_STARTED',
    patient_name: null,
    site_name: null,
    pic: null,
    creator: { id: 'u1', full_name: '[Site Medic 1]' },
    related_case_id: null,
    submitted_at: null,
    info_returned_at: null,
    clinical_submitted_at: null,
    reported_at: null,
    closed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    doctor: null,
    position: null,
    patient: {},
    vital: {},
    geo: {},
    field_situation: {},
    review: {},
    clinical: {},
    evacuation: {},
    ...over,
  }) as CaseDetail

type Route = (req: Request) => Response | Promise<Response>
let routes: Record<string, Route>
let current: CaseDetail
const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = []
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path)

const mine = (over: Record<string, unknown> = {}) => ({
  assignment: { id: 'a1', case_id: 'c1', doctor_id: 'd1', status: 'ASSIGNED', previous_assignment_id: null, assigned_at: new Date().toISOString(), responded_at: null, ended_at: null, reason: null, created_at: new Date().toISOString() },
  case_no: 'MED-2026-000001',
  vessel_name: 'Alpha',
  case_status: 'ESCALATED',
  priority_code: 'P1',
  severity_code: 'CRITICAL',
  patient_name: 'Ahmad',
  site_name: 'Alpha',
  clinical_submitted: false,
  ...over,
})

beforeEach(() => {
  calls.length = 0
  current = detail({
    operational_status: 'ESCALATED',
    workflow: 'CLINICAL_DECISION',
    submitted_at: new Date().toISOString(),
    patient: { name: 'Ahmad' },
    review: { notes_for_doctor: 'Mohon review EKG', escalation_reason: 'Curiga STEMI', decision: 'ESCALATE_TO_DOCTOR' },
  })
  window.history.pushState({}, '', '/')
  routes = {
    'POST /v1/auth/refresh': () => ok(doctor),
    'GET /v1/doctors/me/cases': () => ok([mine(), mine({ assignment: { ...mine().assignment, id: 'a2', case_id: 'c2', status: 'COMPLETED' }, patient_name: 'Selesai' })]),
    'GET /v1/cases/c1': () => ok(current),
    'GET /v1/cases/c1/work-logs': () => ok([]),
    'GET /v1/ref-codes': () => ok([]),
    'PATCH /v1/cases/c1': async (r) => {
      const body = (await r.json()) as { clinical?: Record<string, unknown> }
      current = { ...current, clinical: { ...current.clinical, ...body.clinical } } as CaseDetail
      return ok(current)
    },
    'POST /v1/cases/c1/actions': () => {
      current = { ...current, operational_status: 'IN_PROGRESS', workflow: 'EVACUATION', clinical_submitted_at: new Date().toISOString() }
      return ok(current)
    },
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

const openCase = async () => {
  const queue = await screen.findByRole('complementary', { name: /Escalated queue/ })
  await userEvent.click(await within(queue).findByRole('button', { name: /Ahmad/ }))
}

describe('Doctor workspace (§6.4)', () => {
  it('is the doctor home; queue shows only active assignments', async () => {
    render(<App />)
    const queue = await screen.findByRole('complementary', { name: /Escalated queue/ })
    expect(await within(queue).findByText('Ahmad')).toBeInTheDocument()
    expect(within(queue).queryByText('Selesai')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/doctor')
    expect(screen.getByText('Pilih case dari antrian, atau tunggu eskalasi dari Alarm Center.')).toBeInTheDocument()
  })

  it('patient summary shows the escalation context from Alarm Center', async () => {
    render(<App />)
    await openCase()
    expect(await screen.findByText('Mohon review EKG')).toBeInTheDocument()
    expect(screen.getByText('Escalate to Specialist Doctor')).toBeInTheDocument()
  })

  it('recommend evacuation fills an empty field, submit saves then sends SUBMIT_CLINICAL, then read-only', async () => {
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('button', { name: 'Isi Clinical Decision' }))
    await userEvent.type(await screen.findByLabelText('Diagnosis Utama'), 'STEMI anterior')
    await userEvent.click(screen.getByRole('button', { name: 'Recommend Evacuation' }))
    await waitFor(() => expect(sent('PATCH', '/v1/cases/c1')).toHaveLength(1))
    expect(sent('PATCH', '/v1/cases/c1')[0].body).toMatchObject({
      clinical: { diagnosis_primary: 'STEMI anterior', evacuation_recommendation: 'Direkomendasikan evakuasi segera.' },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Submit to Alarm Center' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/actions').map((c) => c.body)).toEqual([{ action: 'SUBMIT_CLINICAL' }]))
    expect(await screen.findByText('Clinical Decision sudah dikirim ke Alarm Center.')).toBeInTheDocument()
    expect(screen.getByLabelText('Diagnosis Utama')).toBeDisabled()
  })
})
