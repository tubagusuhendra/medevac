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

describe('Perekaman vital (VITAL_RECORDING.md K-7)', () => {
  const session = { id: 's1', device: { id: 'm1', vendor: 'Contec', model: 'CMS8000', external_id: 'KPL-1-MON' }, started_at: new Date().toISOString(), confirmer: { id: 'u1', full_name: '[Site Medic 1]' }, ended_at: null }
  const config = { min_minutes: 5, max_minutes: 240, interval_seconds: 60, quick_options: [15, 30, 60, 120] }
  const running = {
    id: 'r1', status: 'RUNNING', duration_minutes: 30, interval_seconds: 60, started_at: new Date().toISOString(),
    planned_end_at: new Date(Date.now() + 30 * 60_000).toISOString(), ended_at: null, starter: { id: 'ac1', full_name: '[Operator AC]' },
    started_role: 'ALARM_CENTER', stopper: null, stop_reason: null, note: null, points_recorded: 3, gap_intervals: 0,
  }
  const doc = (status: string) => ({ assignment_id: 'a1', doctor_id: 'd1', full_name: 'Dr. Andi Pratama', status, duty_type: null })
  const openVitals = async () => {
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Vital Sign & EKG' }))
  }

  it('an ASSIGNED doctor sees the recording Alarm Center started, but no buttons', async () => {
    current = { ...current, doctor: doc('ASSIGNED') } as CaseDetail
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [running], monitors: [], config })
    await openVitals()
    expect(await screen.findByText('Merekam')).toBeInTheDocument()
    expect(screen.getByText((_, el) => el?.textContent === '30 menit lagi, sedang merekam')).toBeInTheDocument()
    expect(screen.getByText(/oleh \[Operator AC\] \(Alarm Center\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hentikan' })).not.toBeInTheDocument()
    expect(screen.getByText('Terima penugasan untuk dapat memulai atau menghentikan perekaman.')).toBeInTheDocument()
  })

  it('an ACCEPTED doctor starts a recording with a quick duration', async () => {
    current = { ...current, doctor: doc('ACCEPTED') } as CaseDetail
    let recordings: unknown[] = []
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings, monitors: [], config })
    routes['POST /v1/cases/c1/vital-recordings'] = () => ((recordings = [{ ...running, starter: { id: 'd1', full_name: 'Dr. Andi Pratama' }, started_role: 'DOCTOR' }]), ok(recordings[0], 201))
    await openVitals()
    const start = await screen.findByRole('button', { name: 'Mulai rekam' })
    expect(start).toBeDisabled() // no duration yet
    await userEvent.click(screen.getByRole('button', { name: '60' }))
    await userEvent.click(start)
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/vital-recordings').map((c) => c.body)).toEqual([{ duration_minutes: 60, note: null }]))
    expect(await screen.findByText(/oleh Dr. Andi Pratama \(Dokter\)/)).toBeInTheDocument()
  })

  it('stopping asks for a reason', async () => {
    current = { ...current, doctor: doc('IN_CONSULTATION') } as CaseDetail
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [running], monitors: [], config })
    routes['POST /v1/vital-recordings/r1/stop'] = () => ok({ ...running, status: 'STOPPED' })
    await openVitals()
    await userEvent.click(await screen.findByRole('button', { name: 'Hentikan' }))
    const confirmStop = screen.getByRole('button', { name: 'Hentikan perekaman' })
    expect(confirmStop).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Alasan menghentikan (wajib)'), 'Pasien dipindah')
    await userEvent.click(confirmStop)
    await waitFor(() => expect(sent('POST', '/v1/vital-recordings/r1/stop').map((c) => c.body)).toEqual([{ reason: 'Pasien dipindah' }]))
  })

  it('shows the newest finished recording with who stopped it and why', async () => {
    current = { ...current, doctor: doc('ACCEPTED') } as CaseDetail
    const stopped = { ...running, id: 'r0', status: 'STOPPED', ended_at: new Date().toISOString(), stopper: { id: 'd1', full_name: 'Dr. Andi Pratama' }, stop_reason: 'Pasien dipindah' }
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [stopped], monitors: [], config })
    await openVitals()
    expect(await screen.findByText('Terakhir dihentikan')).toBeInTheDocument()
    expect(screen.getByText(/dihentikan Dr\. Andi Pratama: Pasien dipindah/)).toBeInTheDocument()
    expect(screen.getByText('Siap merekam')).toBeInTheDocument()
  })

  it('without a confirmed monitor there is no start form', async () => {
    current = { ...current, doctor: doc('ACCEPTED') } as CaseDetail
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session: null, recordings: [], monitors: [], config })
    await openVitals()
    expect(await screen.findByText(/Belum ada monitor terpasang pada pasien ini/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mulai rekam' })).not.toBeInTheDocument()
  })

  it('sees the confirmed monitor live, labelled not yet saved, without a save button (GATEWAY_CONTEC AS-07)', async () => {
    current = { ...current, doctor: doc('ACCEPTED') } as CaseDetail
    const at = new Date().toISOString()
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [], monitors: [], config })
    routes['GET /v1/cases/c1/monitor-feed'] = () =>
      ok({ state: 'LINKED', stale_after_seconds: 300, session_id: 's1', session_started_at: at, monitors: [{ device: session.device, last_received_at: at, linked: true,
        values: [{ reading_id: 'r1', measure_code: 'SPO2', value: '96', unit: '%', measured_at: at, saved: null }] }] })
    routes['GET /v1/cases/c1/monitor-waveforms'] = () =>
      ok({ calibrated: false, device_id: session.device.id, packets: [
        { channel: '15', label: 'Pleth', measured_at: at, data: btoa(String.fromCharCode(86, 85, 84, 80, 70)) },
        { channel: '7', label: '?', measured_at: at, data: btoa(String.fromCharCode(10, 20, 30)) },
      ] })
    await openVitals()
    const live = await screen.findByRole('list', { name: 'Nilai terbaru monitor KPL-1-MON' })
    const tiles = within(live).getAllByRole('listitem')
    expect(tiles[1]).toHaveTextContent(/SPO2.*96.*%.*LIVE/) // live state tile
    expect(tiles[0]).toHaveTextContent('NO DATA') // HR not sent: never a fake value
    // summary tiles take the live value (SPEC B: no "—" while the monitor sends)
    expect(within(await screen.findByRole('list', { name: 'Ringkasan vital' })).getAllByRole('listitem')[2]).toHaveTextContent(/96.*LIVE/)
    expect(screen.getByText(/Langsung dari monitor, belum tersimpan/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Simpan vital/ })).not.toBeInTheDocument()
    // real waveform: only the channel that has data, labelled as not calibrated
    expect(await screen.findByText('BELUM TERKALIBRASI')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Gelombang PLETH, 5 sampel, belum terkalibrasi' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /Gelombang RESP/ })).not.toBeInTheDocument()
    // an unconfirmed channel is drawn like the others (visible, no click), labelled CHn, never an ECG lead name
    expect(screen.getByRole('img', { name: 'Gelombang CH7 · belum dikonfirmasi, 3 sampel, belum terkalibrasi' })).toBeVisible()
    expect(screen.getByText(/1 kanal berlabel CH belum diberi nama oleh vendor/)).toBeInTheDocument()
    expect(document.querySelector('details')).toBeNull() // nothing folded away
    expect(screen.queryByText(/EKG II|ECG II|Lead II/i)).not.toBeInTheDocument()
    expect(screen.queryByText('SIMULASI')).not.toBeInTheDocument()
  })

  it('shows nothing from an unconfirmed monitor (no preview outside the Site Medic, AS-04)', async () => {
    current = { ...current, doctor: doc('ACCEPTED') } as CaseDetail
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session: null, recordings: [], monitors: [], config })
    routes['GET /v1/cases/c1/monitor-feed'] = () => ok({ state: 'NO_DATA', stale_after_seconds: 300, session_id: null, session_started_at: null, monitors: [] })
    await openVitals()
    expect(await screen.findByText(/Belum ada monitor terpasang pada pasien ini/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Monitor (langsung)' })).not.toBeInTheDocument()
  })
})

describe('Grafik vital dan Riwayat (VR-07/08/11/12)', () => {
  const t0 = Date.now() - 10 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const obs = (min: number, code: string, value: string) => ({
    id: `${code}-${min}`, measure_code: code, value, unit: null, source_type: 'DEVICE', measured_at: at(min), entered_at: at(min), recording_id: 'r1', bucket_start: at(min),
  })
  const config = { min_minutes: 5, max_minutes: 240, interval_seconds: 60, quick_options: [15, 30, 60, 120] }
  const rec = {
    id: 'r1', status: 'COMPLETED', duration_minutes: 10, interval_seconds: 60, started_at: at(0), planned_end_at: at(10), ended_at: at(10),
    starter: { id: 'ac1', full_name: '[Operator AC]' }, started_role: 'ALARM_CENTER', stopper: null, stop_reason: null, note: null, points_recorded: 3, gap_intervals: 2,
  }

  beforeEach(() => {
    current = { ...current, doctor: { assignment_id: 'a1', doctor_id: 'd1', full_name: 'Dr. Andi Pratama', status: 'ACCEPTED', duty_type: null } } as CaseDetail
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session: null, recordings: [rec], monitors: [], config })
    routes['GET /v1/cases/c1/observations'] = () => ok([obs(0, 'HR', '80'), obs(1, 'HR', '84'), obs(4, 'HR', '90'), obs(0, 'SPO2', '96')])
  })

  it('shows one chart per parameter with the last value, and the table', async () => {
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Vital Sign & EKG' }))
    const hr = await screen.findByRole('figure', { name: 'HR: 3 titik tersimpan, 0 titik live' })
    expect(hr.querySelectorAll('polyline')).toHaveLength(1) // minutes 0-1 joined; minute 4 alone (gap not bridged)
    expect(hr.querySelectorAll('[data-lone]')).toHaveLength(1)
    expect(hr.querySelectorAll('[data-gap]')).toHaveLength(7) // buckets 2,3,5..9 of the 10-minute recording are empty
    expect(screen.getByRole('figure', { name: 'SpO₂: 1 titik tersimpan, 0 titik live' })).toBeInTheDocument()
    expect(screen.getByText('3 titik · 7 celah · 1 sesi dalam rentang')).toBeInTheDocument()
    await userEvent.click(screen.getByText('Tabel vital (4)'))
    expect(within(screen.getByRole('table', { name: 'Tabel vital' })).getAllByText('Monitor')).toHaveLength(4)
    await userEvent.click(screen.getByRole('button', { name: '6 jam' }))
    await waitFor(() => expect(sent('GET', '/v1/cases/c1/observations').length).toBeGreaterThanOrEqual(2))
  })

  it('moves live from the monitor without a recording, and nothing is saved (trend only)', async () => {
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session: null, recordings: [], monitors: [], config })
    routes['GET /v1/cases/c1/observations'] = () => ok([])
    routes['GET /v1/cases/c1/monitor-trend'] = () =>
      ok([{ measure_code: 'HR', minute: at(7), value: '82.0' }, { measure_code: 'HR', minute: at(8), value: '86.4' }])
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Vital Sign & EKG' }))
    const hr = await screen.findByRole('figure', { name: 'HR: 0 titik tersimpan, 2 titik live' })
    expect(hr.querySelectorAll('polyline[data-live]')).toHaveLength(1) // dashed live line
    expect(hr.querySelectorAll('[data-gap]')).toHaveLength(0) // no recording: no hatched gaps
    expect(screen.getAllByText('live, belum tersimpan').length).toBeGreaterThan(0)
    expect(screen.queryByText(/Belum ada data rekaman/)).not.toBeInTheDocument()
    expect(sent('POST', '/v1/cases/c1/recordings')).toHaveLength(0) // looking at the trend writes nothing
  })

  it('Riwayat lists items newest first, filters by kind, and opens the recording on the chart', async () => {
    routes['GET /v1/cases/c1/history'] = (r) => {
      const kind = new URL(r.url).searchParams.getAll('kind')
      const all = [
        { id: 'r1', kind: 'RECORDING', title: 'VITAL_RECORDING', event_at: at(0), entered_at: at(0), actor_name: '[Operator AC]', role_code: 'ALARM_CENTER', status: 'COMPLETED', detail: '10 menit · 3 titik · 2 celah', recording_id: 'r1', until: at(10) },
        { id: 'e1', kind: 'ASSESSMENT', title: 'SUBMIT_ASSESSMENT', event_at: at(-30), entered_at: at(-5), actor_name: '[Site Medic 1]', role_code: null, status: null, detail: null, recording_id: null, until: null },
      ]
      return ok(kind.length ? all.filter((i) => kind.includes(i.kind)) : all)
    }
    render(<App />)
    await openCase()
    await userEvent.click(await screen.findByRole('tab', { name: 'Riwayat' }))
    const list = await screen.findByRole('list', { name: 'Riwayat' })
    const items = within(list).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Perekaman vital')
    expect(items[0]).toHaveTextContent('Selesai')
    expect(items[0]).toHaveTextContent('10 menit · 3 titik · 2 celah')
    expect(items[1]).toHaveTextContent('Assessment Site Medic dikirim')
    expect(items[1]).toHaveTextContent('diinput') // input time differs from event time (RA-02)
    await userEvent.click(screen.getByRole('button', { name: 'Perekaman' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Riwayat' })).getAllByRole('listitem')).toHaveLength(1))
    await userEvent.click(screen.getByRole('button', { name: 'Lihat di grafik' }))
    expect(await screen.findByText(/Rentang perekaman/)).toBeInTheDocument()
  })
})
