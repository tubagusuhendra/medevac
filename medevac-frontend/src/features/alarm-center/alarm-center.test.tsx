import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import type { CaseDetail } from '../cases/api'

vi.mock('../../components/LocationMap', () => ({ LocationMap: () => null }))

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const alarm = {
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u2', username: 'alarm1', full_name: '[Operator 1]' },
  context: { scope_id: 's2', role_code: 'ALARM_CENTER', vessel_id: null, vessel_name: null },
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
const actions = () => sent('POST', '/v1/cases/c1/actions').map((c) => c.body)

const submitted = (over: Partial<CaseDetail> = {}) =>
  detail({ workflow: 'ALARM_REVIEW', submitted_at: new Date().toISOString(), patient: { name: 'Ahmad' }, patient_name: 'Ahmad', site_name: 'Alpha', geo: { site_name: 'Alpha' }, ...over })

beforeEach(() => {
  calls.length = 0
  current = submitted()
  window.history.pushState({}, '', '/alarm-center')
  routes = {
    'POST /v1/auth/refresh': () => ok(alarm),
    'GET /v1/cases': () => ok([current]),
    'GET /v1/cases/c1': () => ok(current),
    'GET /v1/cases/c1/events': () => ok([]),
    'GET /v1/cases/c1/work-logs': () => ok([]),
    'GET /v1/cases/c1/audit': () => ok([]),
    'GET /v1/ref-codes': () => ok([]),
    'GET /v1/referral-facilities': () => ok([]),
    'GET /v1/doctors/on-duty': () => ok([{ id: 'd1', full_name: 'dr. Andi', duty_type: 'MAIN', busy: false }]),
    'PATCH /v1/cases/c1': async (r) => {
      const body = (await r.json()) as { review?: Record<string, unknown> }
      current = { ...current, review: { ...current.review, ...body.review } } as CaseDetail
      return ok(current)
    },
    'POST /v1/cases/c1/actions': async (r) => {
      const { action } = (await r.json()) as { action: string }
      const next: Record<string, Partial<CaseDetail>> = {
        CLAIM: { operational_status: 'ASSIGNED' },
        ESCALATE: { operational_status: 'ESCALATED', workflow: 'CLINICAL_DECISION' },
        CLOSE: { operational_status: 'CLOSED', workflow: 'CLOSED' },
      }
      current = { ...current, ...next[action] }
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
  const queue = await screen.findByRole('complementary', { name: /Case queue/ })
  await userEvent.click(await within(queue).findByRole('button', { name: /Ahmad/ }))
}

describe('Alarm Center console (§6.3)', () => {
  it('is the Alarm Center home; the queue counts submitted cases, an own draft is listed apart as Draft saya', async () => {
    routes['GET /v1/cases'] = () => ok([current, detail({ id: 'd9', case_no: 'MED-2026-000009', patient_name: 'Draft' })])
    window.history.pushState({}, '', '/')
    render(<App />)
    const queue = await screen.findByRole('complementary', { name: /Case queue/ })
    expect(await within(queue).findByText('Ahmad')).toBeInTheDocument()
    expect(within(queue).getByRole('heading', { name: /Case queue/ })).toHaveTextContent('1') // draft not counted
    const drafts = within(queue).getByRole('list', { name: 'Draft saya' })
    expect(within(drafts).getByText('MED-2026-000009 · Draft', { exact: false })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/alarm-center')
  })

  it('opening a New case claims it', async () => {
    render(<App />)
    await openCase()
    await waitFor(() => expect(actions()).toEqual([{ action: 'CLAIM' }]))
    expect(await screen.findByRole('tab', { name: 'Summary', selected: true })).toBeInTheDocument()
    expect(await screen.findByText('Case di-claim (Assigned).')).toBeInTheDocument()
  })

  it('claim 409: tells the operator someone else took the case', async () => {
    routes['POST /v1/cases/c1/actions'] = () => fail(409, 'CASE_ALREADY_CLAIMED', 'Kasus sudah diambil operator lain')
    render(<App />)
    await openCase()
    expect(await screen.findByText('Case sudah diambil operator lain.')).toBeInTheDocument()
  })

  it('Alarm Center may start a vital recording before any doctor is assigned (K-7)', async () => {
    current = submitted({ operational_status: 'ASSIGNED', doctor: null })
    routes['GET /v1/cases/c1/attachments'] = () => ok([])
    routes['GET /v1/cases/c1/vital-panel'] = () =>
      ok({
        session: { id: 's1', device: { id: 'm1', vendor: 'Contec', model: 'CMS8000', external_id: 'KPL-1-MON' }, started_at: new Date().toISOString(), confirmer: { id: 'u1', full_name: '[Site Medic 1]' }, ended_at: null },
        recordings: [],
        monitors: [],
        config: { min_minutes: 5, max_minutes: 240, interval_seconds: 60, quick_options: [15, 30, 60, 120] },
      })
    routes['POST /v1/cases/c1/vital-recordings'] = () => fail(422, 'DURATION_OUT_OF_RANGE', 'Durasi harus 5–240 menit')
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Assessment' }))
    const minutes = await screen.findByLabelText('Durasi bebas (menit)')
    await userEvent.type(minutes, '3')
    expect(screen.getByRole('button', { name: 'Mulai rekam' })).toBeDisabled() // below the minimum
    await userEvent.clear(minutes)
    await userEvent.type(minutes, '45')
    await userEvent.click(screen.getByRole('button', { name: 'Mulai rekam' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/vital-recordings').map((c) => c.body)).toEqual([{ duration_minutes: 45, note: null }]))
    expect(await screen.findByText('Durasi harus 5–240 menit')).toBeInTheDocument() // API error shown
  })

  it('Alarm Center picks a monitor in use on another case and moves it here, no banner (VR-01)', async () => {
    current = submitted({ operational_status: 'ASSIGNED', doctor: null })
    routes['GET /v1/cases/c1/attachments'] = () => ok([])
    const m = (over: object) => ({ vendor: 'Contec', model: 'CMS8000', in_use: false, active_case_id: null, active_case_no: null, recording_running: false, ...over })
    routes['GET /v1/cases/c1/vital-panel'] = () =>
      ok({
        session: null,
        recordings: [],
        monitors: [m({ id: 'm1', external_id: 'KPL-1-MON', in_use: true, active_case_id: 'c9', active_case_no: 'MDV-9', recording_running: true }), m({ id: 'm2', external_id: 'KPL-2-MON' })],
        config: { min_minutes: 5, max_minutes: 240, interval_seconds: 60, quick_options: [15] },
      })
    routes['POST /v1/cases/c1/monitor-sessions'] = () => ok({ id: 's1', device: { id: 'm1', vendor: 'Contec', model: 'CMS8000', external_id: 'KPL-1-MON' } }, 201)
    render(<App />)
    await openCase()
    expect(screen.queryByRole('tab', { name: 'Timeline' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Executive View' })).toBeNull()
    await userEvent.click(await screen.findByRole('tab', { name: 'Assessment' }))
    // One place only: the Perekaman vital panel lists each monitor with its state; no status banners.
    expect(await screen.findByRole('radio', { name: /KPL-1-MON.*Dipakai MDV-9 · sedang merekam/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /KPL-2-MON.*Tersedia/ })).toBeInTheDocument()
    expect(screen.queryByText(/sedang terpasang di/)).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: /KPL-1-MON/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Pindahkan ke pasien ini' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Monitor KPL-1-MON sedang merekam di kasus MDV-9')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ya, pindahkan' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/monitor-sessions').map((c) => c.body)).toEqual([{ device_id: 'm1' }]))
  })

  it('moves a monitor without a dialog when nothing is recording on the old case', async () => {
    current = submitted({ operational_status: 'ASSIGNED', doctor: null })
    routes['GET /v1/cases/c1/attachments'] = () => ok([])
    routes['GET /v1/cases/c1/vital-panel'] = () =>
      ok({
        session: null,
        recordings: [],
        monitors: [{ id: 'm1', vendor: 'Contec', model: 'CMS8000', external_id: 'KPL-1-MON', in_use: true, active_case_id: 'c9', active_case_no: 'MDV-9', recording_running: false }],
        config: { min_minutes: 5, max_minutes: 240, interval_seconds: 60, quick_options: [15] },
      })
    routes['POST /v1/cases/c1/monitor-sessions'] = () => ok({ id: 's1', device: { id: 'm1', vendor: 'Contec', model: 'CMS8000', external_id: 'KPL-1-MON' } }, 201)
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Assessment' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Pindahkan ke pasien ini' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/monitor-sessions').map((c) => c.body)).toEqual([{ device_id: 'm1' }]))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('escalate needs a doctor, then saves the review and sends ESCALATE with doctor_id', async () => {
    current = submitted({ operational_status: 'ASSIGNED' })
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Alarm Center Review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Escalate to Doctor' }))
    expect(await screen.findByText('Pilih dokter di field Assigned Doctor sebelum Escalate.')).toBeInTheDocument()
    expect(actions()).toEqual([])

    await userEvent.selectOptions(await screen.findByLabelText('Assigned Doctor'), 'd1')
    await userEvent.click(screen.getByRole('button', { name: 'Escalate to Doctor' }))
    await waitFor(() => expect(actions()).toEqual([{ action: 'ESCALATE', doctor_id: 'd1' }]))
    expect(sent('PATCH', '/v1/cases/c1')[0].body).toMatchObject({ review: { assigned_doctor_id: 'd1' } })
  })

  it('close case only when Resolved, with closure notes as the reason', async () => {
    current = submitted({ operational_status: 'RESOLVED' })
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Alarm Center Review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Close Case' }))
    expect(await screen.findByText('Isi Closure Notes sebelum menutup case.')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Closure Notes'), 'Pasien stabil')
    await userEvent.click(screen.getByRole('button', { name: 'Close Case' }))
    await waitFor(() => expect(actions()).toEqual([{ action: 'CLOSE', reason: 'Pasien stabil' }]))
  })

  it('evacuation: Request Helikopter keeps the picked status, then Update sends it', async () => {
    current = submitted({ operational_status: 'IN_PROGRESS', workflow: 'EVACUATION', evacuation_status: 'REQUESTED' })
    // The server copy refreshes after every save; it must not wipe the status the operator picked.
    routes['PATCH /v1/cases/c1'] = async (r) => {
      const body = (await r.json()) as { evacuation?: Record<string, unknown> }
      current = { ...current, evacuation: { ...current.evacuation, ...body.evacuation } } as CaseDetail
      return ok(current)
    }
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Evacuation & Referral' }))
    const status = await screen.findByLabelText('Evacuation Status')
    await userEvent.selectOptions(status, 'EN_ROUTE')
    await userEvent.click(screen.getByRole('button', { name: 'Request Helikopter' }))
    await waitFor(() => expect(sent('PATCH', '/v1/cases/c1')).toHaveLength(1))
    expect(await screen.findByText('Request Helikopter dicatat.')).toBeInTheDocument()
    expect(screen.getByLabelText('Evacuation Status')).toHaveValue('EN_ROUTE')
    await userEvent.click(screen.getByRole('button', { name: 'Update Evacuation Status' }))
    await waitFor(() => expect(actions()).toEqual([{ action: 'UPDATE_EVACUATION', evacuation_status: 'EN_ROUTE' }]))
  })

  it('final report only after Resolved/Closed', async () => {
    current = submitted({ operational_status: 'ASSIGNED' })
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Final Report' }))
    expect(await screen.findByText('Final Report hanya tersedia setelah case Resolved atau Closed.')).toBeInTheDocument()
  })

  it('flags a case location far from the vessel, with a weak-source hint for IP', async () => {
    current = submitted({
      operational_status: 'ASSIGNED',
      geo: { lat: -5.5, lng: 112.7, source: 'IP_LOCATION' },
      geo_check: { distance_km: 11.1, threshold_km: 5, mismatch: true, source: 'IP_LOCATION' },
    })
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Assessment' }))
    const flag = await screen.findByText(/dari posisi kapal terakhir \(ambang 5 km\)/)
    expect(flag).toHaveTextContent('11.1 km')
    expect(flag).toHaveTextContent('Sumber lokasi kurang andal (IP/manual)')
  })

  describe('Alarm Center that also holds the Site Medic role (ACS-01..03)', () => {
    const both = {
      ...alarm,
      context: { scope_id: 's2', role_code: 'ALARM_CENTER', vessel_id: 'v1', vessel_name: '[Kapal A]' },
      contexts: [
        { scope_id: 's2', role_code: 'ALARM_CENTER', vessel_id: 'v1', vessel_name: '[Kapal A]' },
        { scope_id: 's3', role_code: 'SITE_MEDIC', vessel_id: 'v1', vessel_name: '[Kapal A]' },
      ],
    }
    const vessels = [
      { id: 'v1', code: 'VSL-1', name: 'Kapal A' },
      { id: 'v2', code: 'VSL-2', name: 'Kapal B' },
    ]

    it('plain Alarm Center has no "+ New Emergency Case" button', async () => {
      render(<App />)
      await screen.findByRole('complementary', { name: /Case queue/ })
      expect(screen.queryByRole('button', { name: '+ New Emergency Case' })).not.toBeInTheDocument()
    })

    it('creates a draft with the default vessel, changes it when needed, and stays in the Alarm Center', async () => {
      routes['POST /v1/auth/refresh'] = () => ok(both)
      routes['GET /v1/vessels'] = () => ok(vessels)
      const draft = detail({ id: 'c9', case_no: 'MED-2026-000009', source: 'ALARM_CENTER', submitted_at: null, workflow: 'ASSESSMENT', patient: {}, geo: {} })
      routes['POST /v1/cases/drafts'] = () => ((current = draft), ok(draft, 201))
      routes['GET /v1/cases/c9'] = () => ok(draft)
      routes['GET /v1/cases/c9/work-logs'] = () => ok([])
      routes['GET /v1/cases/c9/attachments'] = () => ok([])
      render(<App />)
      await userEvent.click(await screen.findByRole('button', { name: '+ New Emergency Case' }))
      const dialog = await screen.findByRole('dialog', { name: 'New Emergency Case' })
      const select = within(dialog).getByLabelText('Kapal / lokasi')
      await waitFor(() => expect(select).toHaveValue('v1')) // default = vessel of the active scope
      await userEvent.selectOptions(select, 'v2') // emergency: can be changed
      await userEvent.click(within(dialog).getByRole('button', { name: 'Buat draft' }))
      await waitFor(() => expect(sent('POST', '/v1/cases/drafts')).toHaveLength(1))
      expect(sent('POST', '/v1/cases/drafts')[0].body).toEqual({ vessel_id: 'v2' })
      // Still on the Alarm Center page, now showing the Site Medic form for its own draft.
      expect(window.location.pathname).toBe('/alarm-center')
      expect(window.location.search).toBe('?case=c9')
      expect(await screen.findByLabelText('Nama Karyawan')).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Submit to Alarm Center' })).toBeInTheDocument()
    })

    it('deletes its own draft after the modal is confirmed, and returns to the empty workspace', async () => {
      routes['POST /v1/auth/refresh'] = () => ok(both)
      const draft = detail({ id: 'c9', case_no: 'MED-2026-000009', source: 'ALARM_CENTER', submitted_at: null, workflow: 'ASSESSMENT', patient: {}, geo: {} })
      routes['GET /v1/cases'] = () => ok([draft])
      routes['GET /v1/cases/c9'] = () => ok(draft)
      routes['GET /v1/cases/c9/work-logs'] = () => ok([])
      routes['GET /v1/cases/c9/attachments'] = () => ok([])
      routes['DELETE /v1/cases/c9'] = () => ok(null)
      window.history.pushState({}, '', '/alarm-center?case=c9')
      render(<App />)
      await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
      const dialog = await screen.findByRole('alertdialog', { name: 'Hapus draft ini?' })
      await userEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
      expect(sent('DELETE', '/v1/cases/c9')).toHaveLength(0)
      await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Hapus draft' }))
      await waitFor(() => expect(sent('DELETE', '/v1/cases/c9')).toHaveLength(1))
      await waitFor(() => expect(window.location.search).toBe(''))
    })

    it('a scope for all vessels must pick one before the draft can be created', async () => {
      routes['POST /v1/auth/refresh'] = () =>
        ok({ ...both, context: { scope_id: 's2', role_code: 'ALARM_CENTER', vessel_id: null, vessel_name: null }, contexts: both.contexts })
      routes['GET /v1/vessels'] = () => ok(vessels)
      render(<App />)
      await userEvent.click(await screen.findByRole('button', { name: '+ New Emergency Case' }))
      const dialog = await screen.findByRole('dialog', { name: 'New Emergency Case' })
      expect(within(dialog).getByRole('button', { name: 'Buat draft' })).toBeDisabled()
      await userEvent.selectOptions(within(dialog).getByLabelText('Kapal / lokasi'), 'v2')
      expect(within(dialog).getByRole('button', { name: 'Buat draft' })).toBeEnabled()
    })
  })
})
