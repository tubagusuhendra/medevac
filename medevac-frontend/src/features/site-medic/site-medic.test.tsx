import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import type { CaseDetail } from '../cases/api'
import { setPhone } from '../../test-utils'
import { toBody } from './SiteMedicPage'

// Leaflet needs a real layout engine; the map is replaced by a button that "clicks" a point.
vi.mock('../../components/LocationMap', () => ({
  LocationMap: ({ lat, lng, accuracyM, onPick }: { lat: number | null; lng: number | null; accuracyM?: number | null; onPick?: (a: number, b: number) => void }) => (
    <button type="button" data-testid="map" data-pos={`${lat},${lng},${accuracyM}`} disabled={!onPick} onClick={() => onPick?.(-6.1, 106.8)} />
  ),
}))

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const medic = {
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: 'u1', username: 'medic1', full_name: '[Site Medic 1]' },
  context: { scope_id: 's1', role_code: 'SITE_MEDIC', vessel_id: 'v1', vessel_name: '[Kapal 1]' },
  contexts: [],
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': RID } })
const ok = (data: unknown, status = 200) => json(status, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 50 }, error: null })
const page = (data: unknown[], meta: Record<string, unknown> = {}) =>
  json(200, { success: true, request_id: RID, data, meta: { next_cursor: null, limit: 50, ...meta }, error: null })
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

beforeEach(() => {
  calls.length = 0
  current = detail()
  window.history.pushState({}, '', '/site-medic')
  routes = {
    'POST /v1/auth/refresh': () => ok(medic),
    'GET /v1/cases': () => ok([current]),
    'GET /v1/cases/c1': () => ok(current),
    'GET /v1/cases/c1/work-logs': () => ok([]),
    'GET /v1/ref-codes': (r) => {
      const group = new URL(r.url).searchParams.get('group')
      const code = (c: string, i: number) => ({ code_group: group, code: c, label: c, sort_order: i, active: true })
      if (group === 'COMPANY') return ok([{ code_group: 'COMPANY', code: 'PHE', label: 'PT Pertamina Hulu Energi', sort_order: 1, active: true }])
      return ok(group === 'LOCATION_SOURCE' ? ['BROWSER_GPS', 'MOBILE_GPS', 'IP_LOCATION', 'MANUAL'].map(code) : [])
    },
    'POST /v1/cases/drafts': () => ok(current, 201),
    'PATCH /v1/cases/c1': async (r) => {
      const body = (await r.json()) as { patient?: { name?: string }; geo?: { site_name?: string } }
      current = detail({ ...current, patient: { ...current.patient, ...body.patient }, geo: { ...current.geo, ...body.geo } })
      return ok(current)
    },
    'POST /v1/cases/c1/actions': () => {
      current = detail({ ...current, workflow: 'ALARM_REVIEW', submitted_at: new Date().toISOString() })
      return ok(current)
    },
    'DELETE /v1/cases/c1': () => ok(null),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const key = `${req.method} ${url.pathname}`
      const multipart = req.headers.get('content-type')?.startsWith('multipart/') ?? false
      const text = req.method === 'GET' || multipart ? '' : await req.clone().text()
      calls.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null })
      const route = routes[key]
      return route ? route(req) : fail(404, 'NOT_FOUND', key)
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('Site Medic workspace (§6.2)', () => {
  it('is the home screen after login', async () => {
    window.history.pushState({}, '', '/')
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Site Medic Workspace', level: 1 })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/site-medic')
  })

  it('new draft -> fill name and site -> submit sends PATCH then SUBMIT_ASSESSMENT', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: '+ New Emergency Case' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/drafts')).toHaveLength(1))
    const name = await screen.findByLabelText('Nama Karyawan')
    expect(screen.getByText('Field intake · Editable · New draft')).toBeInTheDocument()

    // Submit without the two required fields is blocked on the client.
    await userEvent.click(screen.getByRole('button', { name: 'Submit to Alarm Center' }))
    expect(await screen.findByText('Lengkapi Nama Karyawan dan Nama Lokasi sebelum submit.')).toBeInTheDocument()
    expect(sent('POST', '/v1/cases/c1/actions')).toHaveLength(0)

    await userEvent.type(name, 'Pasien Sintetis')
    await userEvent.type(screen.getByLabelText('Nama Lokasi / Site Name'), 'Platform Alpha')
    await userEvent.selectOptions(screen.getByLabelText('Company'), 'PHE')
    await userEvent.click(screen.getByRole('button', { name: 'Submit to Alarm Center' }))

    await waitFor(() => expect(sent('POST', '/v1/cases/c1/actions')).toHaveLength(1))
    const patch = sent('PATCH', '/v1/cases/c1')[0].body as { patient: Record<string, unknown>; geo: Record<string, unknown> }
    expect(patch.patient).toMatchObject({ name: 'Pasien Sintetis', company: 'PHE' })
    expect(patch.geo).toMatchObject({ site_name: 'Platform Alpha' })
    expect(sent('POST', '/v1/cases/c1/actions')[0].body).toEqual({ action: 'SUBMIT_ASSESSMENT' })
    // After submit the case is locked and the Delete button is gone.
    expect(await screen.findByText('Case ini tidak dapat diedit (status: New).')).toBeInTheDocument()
    expect(screen.getByLabelText('Nama Karyawan')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('pending information: banner with the Alarm Center note, form editable again', async () => {
    current = detail({
      operational_status: 'PENDING_INFORMATION',
      submitted_at: new Date().toISOString(),
      patient: { name: '[Pasien]' },
      review: { notes_for_site_medic: 'Lengkapi vital sign' },
    })
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    expect(await screen.findByText(/Lengkapi vital sign/)).toBeInTheDocument()
    expect(screen.getByLabelText('Nama Karyawan')).toBeEnabled()
    expect(screen.getByText('Field intake · Editable · Existing case')).toBeInTheDocument()
  })

  it('my cases chips: server filter by group, numbers from meta.counts', async () => {
    const closed = detail({ id: 'c2', case_no: 'MED-2026-000002', operational_status: 'CLOSED', workflow: 'CLOSED', submitted_at: new Date().toISOString(), patient_name: '[Tutup]' })
    const counts = { all: 2, editable: 1, pending: 0, locked: 1 }
    routes['GET /v1/cases'] = (r) => (new URL(r.url).searchParams.get('group') === 'LOCKED' ? page([closed], { total: 1, counts }) : page([current, closed], { total: 2, counts }))
    render(<App />)
    const list = await screen.findByRole('complementary', { name: /My cases/ })
    expect(await within(list).findByText('MED-2026-000002')).toBeInTheDocument()
    expect(within(list).getByRole('heading', { name: /My cases/ })).toHaveTextContent('2')
    const locked = await within(list).findByRole('button', { name: 'Locked 1' })
    await userEvent.click(locked)
    expect(locked).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(within(list).queryByText('MED-2026-000001')).not.toBeInTheDocument())
    expect(within(list).getByText('MED-2026-000002')).toBeInTheDocument()
  })

  it('my cases: search by case number goes to the server, list and counts use the same q', async () => {
    const other = detail({ id: 'c4', case_no: 'MED-2026-000004', submitted_at: new Date().toISOString() })
    routes['GET /v1/cases'] = (r) =>
      new URL(r.url).searchParams.get('q') === '000004'
        ? page([other], { total: 1, counts: { all: 1, editable: 0, pending: 1, locked: 0 } })
        : page([current, other], { total: 2, counts: { all: 2, editable: 1, pending: 1, locked: 0 } })
    render(<App />)
    const list = await screen.findByRole('complementary', { name: /My cases/ })
    expect(await within(list).findByText('MED-2026-000001')).toBeInTheDocument()
    await userEvent.type(within(list).getByRole('searchbox', { name: 'Cari case' }), '000004')
    await waitFor(() => expect(within(list).queryByText('MED-2026-000001')).not.toBeInTheDocument())
    expect(within(list).getByText('MED-2026-000004')).toBeInTheDocument()
    expect(within(list).getByRole('heading', { name: /My cases/ })).toHaveTextContent('1')
    expect(within(list).getByRole('button', { name: 'Pending 1' })).toBeInTheDocument()
  })

  it('my cases: "Muat lebih banyak" loads the next page with the cursor', async () => {
    const second = detail({ id: 'c3', case_no: 'MED-2026-000003', submitted_at: new Date().toISOString() })
    routes['GET /v1/cases'] = (r) =>
      new URL(r.url).searchParams.get('cursor') === 'p2' ? page([second]) : page([current], { next_cursor: 'p2', total: 2, counts: { all: 2, editable: 1, pending: 1, locked: 0 } })
    render(<App />)
    const list = await screen.findByRole('complementary', { name: /My cases/ })
    const more = await within(list).findByRole('button', { name: 'Muat lebih banyak (1 dari 2)' })
    await userEvent.click(more)
    expect(await within(list).findByText('MED-2026-000003')).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: /Muat lebih banyak/ })).not.toBeInTheDocument()
  })

  it('delete a draft: modal Batal keeps it, Hapus draft deletes it (no browser confirm)', async () => {
    const native = vi.spyOn(window, 'confirm')
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Hapus draft ini?' })
    expect(within(dialog).getByRole('button', { name: 'Batal' })).toHaveFocus() // Enter never deletes by accident
    await userEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(sent('DELETE', '/v1/cases/c1')).toHaveLength(0)

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Hapus draft' }))
    await waitFor(() => expect(sent('DELETE', '/v1/cases/c1')).toHaveLength(1))
    expect(window.location.search).toBe('')
    expect(native).not.toHaveBeenCalled()
  })
})

describe('GPS Location (SM-29, docs/specs/GPS_LOCATION.md)', () => {
  const stubGeo = (impl: (ok: PositionCallback, fail: PositionErrorCallback, opts?: PositionOptions) => void) => {
    const getCurrentPosition = vi.fn(impl)
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } })
    return getCurrentPosition
  }
  const fix = (accuracy: number) =>
    ({ coords: { latitude: -5.123456789, longitude: 112.5, accuracy }, timestamp: Date.parse('2026-01-01T00:00:00Z') }) as GeolocationPosition
  const open = async () => {
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    return screen.findByRole('button', { name: 'Ambil Lokasi Saat Ini' })
  }

  it('fills the fix with high accuracy options; desktop = BROWSER_GPS, phone = MOBILE_GPS', async () => {
    const get = stubGeo((ok) => ok(fix(8)))
    await userEvent.click(await open())
    expect(get.mock.calls[0][2]).toEqual({ enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
    expect(screen.getByLabelText('GPS Latitude')).toHaveValue(-5.123457)
    expect(screen.getByLabelText('Location Source')).toHaveValue('BROWSER_GPS')
    expect(screen.getByTestId('map')).toHaveAttribute('data-pos', '-5.123457,112.5,8')
    expect(screen.queryByText(/Akurasi rendah/)).not.toBeInTheDocument()

    setPhone(true)
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(screen.getByLabelText('Location Source')).toHaveValue('MOBILE_GPS')
  })

  it('warns on low accuracy without rejecting the fix', async () => {
    stubGeo((ok) => ok(fix(500)))
    await userEvent.click(await open())
    expect(screen.getByText('Akurasi rendah (±500 m). Periksa titik di peta atau isi manual.')).toBeInTheDocument()
  })

  it.each([
    [1, 'Izin lokasi ditolak. Aktifkan izin lokasi di browser atau isi manual.'],
    [3, 'Lokasi tidak didapat dalam 15 detik. Coba lagi atau isi manual.'],
  ])('error code %i shows its message', async (code, msg) => {
    stubGeo((_, fail) => fail({ code } as GeolocationPositionError))
    await userEvent.click(await open())
    expect(await screen.findByText(msg)).toBeInTheDocument()
  })

  it('plain HTTP: explains geolocation needs HTTPS, does not call the API', async () => {
    const get = stubGeo((ok) => ok(fix(8)))
    vi.stubGlobal('isSecureContext', false)
    await userEvent.click(await open())
    expect(get).not.toHaveBeenCalled()
    expect(screen.getAllByText(/hanya tersedia lewat HTTPS/).length).toBeGreaterThan(0)
  })

  it('a point picked on the map or typed is MANUAL without accuracy', async () => {
    stubGeo((ok) => ok(fix(8)))
    await userEvent.click(await open())
    await userEvent.click(screen.getByTestId('map'))
    expect(screen.getByLabelText('GPS Latitude')).toHaveValue(-6.1)
    expect(screen.getByLabelText('Location Source')).toHaveValue('MANUAL')
    expect(screen.getByLabelText('Location Accuracy (m)')).toHaveValue(null)
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Ambil Lokasi Saat Ini' }))
    await userEvent.type(screen.getByLabelText('GPS Longitude'), '1')
    expect(screen.getByLabelText('Location Source')).toHaveValue('MANUAL')
  })
})

describe('toBody', () => {
  it('turns strings into API types and drops allergy detail when the answer is "Tidak"', () => {
    const body = toBody({
      patient: { name: ' A ', employee_id: '', company: '', age: '34', last_meal: '', has_allergies: 'no', allergies: 'x', has_medications: 'yes', medications: 'Paracetamol', past_history: '', events: '' },
      geo: { site_name: 'S', facility_type: '', source: '', lat: '-5.42', lng: '', accuracy_m: '', measured_at: '' },
      field_situation: { incident_at: '', condition: '', chronology: '', env_risk: '', evac_access: '' },
    })
    expect(body.patient).toMatchObject({ name: 'A', employee_id: null, age: 34, has_allergies: false, allergies: null, has_medications: true, medications: 'Paracetamol' })
    expect(body.geo).toMatchObject({ lat: -5.42, lng: null, measured_at: null })
    expect(body).not.toHaveProperty('vital') // Site Medic has no manual vital snapshot
  })
})

describe('attachments (P1.02)', () => {
  const att = (over: Record<string, unknown> = {}) => ({
    id: 'a1', case_id: 'c1', category: 'DOCUMENT', file_name: 'surat.pdf', content_type: 'application/pdf', size_bytes: 2048,
    sha256: 'f'.repeat(64), caption: null, event_at: null, created_at: new Date().toISOString(),
    uploader: { id: 'u1', full_name: '[Site Medic 1]' }, ...over,
  })

  it('uploads each picked file as multipart with its category, then lists it', async () => {
    let rows: unknown[] = []
    let form = ''
    routes['GET /v1/cases/c1/attachments'] = () => ok(rows)
    routes['POST /v1/cases/c1/attachments'] = async (r) => {
      // Raw multipart text: jsdom File -> undici drops name/bytes, so only the parts are checked here;
      // the real file reaching the API is covered by the Playwright E2E.
      form = await r.text()
      rows = [att()]
      return ok(rows[0], 201)
    }
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    expect(await screen.findByText('Belum ada lampiran.')).toBeInTheDocument()
    const pdf = new File(['%PDF-1.7'], 'surat.pdf', { type: 'application/pdf' })
    await userEvent.upload(screen.getByLabelText('Upload Dokumen'), pdf)
    const list = await screen.findByRole('list', { name: 'Lampiran' })
    expect(within(list).getByText('surat.pdf')).toBeInTheDocument()
    expect(form).toMatch(/name="category"\r\n\r\nDOCUMENT/)
    expect(form).toMatch(/name="file"; filename=/)
    expect(within(list).getByRole('button', { name: 'Hapus surat.pdf' })).toBeInTheDocument() // own file, editable case
    expect(await screen.findByText('surat.pdf terunggah.')).toBeInTheDocument() // confirmation toast
  })

  it('Hapus own attachment asks in a modal, then sends DELETE', async () => {
    let rows: unknown[] = [att()]
    routes['GET /v1/cases/c1/attachments'] = () => ok(rows)
    routes['DELETE /v1/cases/c1/attachments/a1'] = () => ((rows = []), ok(null))
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Hapus surat.pdf' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Hapus lampiran surat.pdf?' })
    expect(sent('DELETE', '/v1/cases/c1/attachments/a1')).toHaveLength(0)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(sent('DELETE', '/v1/cases/c1/attachments/a1')).toHaveLength(1))
    expect(await screen.findByText('Belum ada lampiran.')).toBeInTheDocument()
  })

  it('Lihat opens the file in a dialog; HEIC says it is stored but this browser cannot show it', async () => {
    routes['GET /v1/cases/c1/attachments'] = () => ok([att({ id: 'h1', category: 'PHOTO', file_name: 'iphone.heic', content_type: 'image/heic' })])
    routes['GET /v1/cases/c1/attachments/h1/content'] = () => new Response('x', { status: 200, headers: { 'content-type': 'image/heic' } }) // string body: jsdom's Blob is not undici's
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Lihat iphone.heic' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pratinjau iphone.heic' })
    expect(await within(dialog).findByText(/File tersimpan dengan benar.*HEIC/)).toBeInTheDocument()
  })

  it('uploads on a plain-HTTP page, where crypto.randomUUID does not exist', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) }) // http://IP staging
    routes['GET /v1/cases/c1/attachments'] = () => ok([])
    routes['POST /v1/cases/c1/attachments'] = () => ok(att(), 201)
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    await screen.findByText('Belum ada lampiran.')
    await userEvent.upload(screen.getByLabelText('Upload Dokumen'), new File(['%PDF-1.7'], 'surat.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/attachments')).toHaveLength(1))
  })

  it('a rejected file shows the error with request_id and can be dropped', async () => {
    routes['GET /v1/cases/c1/attachments'] = () => ok([])
    routes['POST /v1/cases/c1/attachments'] = () => fail(422, 'ATTACHMENT_TYPE_NOT_ALLOWED', 'Jenis file tidak diizinkan untuk kategori ini')
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    await screen.findByText('Belum ada lampiran.')
    await userEvent.upload(screen.getByLabelText('Upload Foto'), new File(['x'], 'palsu.jpg', { type: 'image/jpeg' }))
    const running = await screen.findByRole('list', { name: 'Unggahan berjalan' })
    expect(await within(running).findByText('Jenis file tidak diizinkan untuk kategori ini')).toBeInTheDocument()
    expect(within(running).getByText(`ID permintaan: ${RID}`)).toBeInTheDocument()
    await userEvent.click(within(running).getByRole('button', { name: 'Buang' }))
    expect(screen.queryByRole('list', { name: 'Unggahan berjalan' })).not.toBeInTheDocument()
  })

  it('locked case: list and download only, no upload or delete', async () => {
    current = detail({ workflow: 'ALARM_REVIEW', submitted_at: new Date().toISOString() })
    routes['GET /v1/cases/c1/attachments'] = () => ok([att()])
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    const list = await screen.findByRole('list', { name: 'Lampiran' })
    expect(within(list).getByRole('button', { name: 'Unduh surat.pdf' })).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: 'Hapus surat.pdf' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload Foto' })).not.toBeInTheDocument()
  })
})


describe('patient monitor session (VITAL_RECORDING.md VR-01, VR-08)', () => {
  const config = { min_minutes: 5, max_minutes: 240, interval_seconds: 60, quick_options: [15, 30, 60, 120] }
  const monitor = { id: 'm1', vendor: 'Contec', model: 'CMS8000', external_id: 'KPL-1-MON' }
  const session = { id: 's1', device: monitor, started_at: new Date().toISOString(), confirmer: { id: 'u1', full_name: '[Site Medic 1]' }, ended_at: null }
  const running = {
    id: 'r1', status: 'RUNNING', duration_minutes: 60, interval_seconds: 60, started_at: new Date().toISOString(),
    planned_end_at: new Date(Date.now() + 34 * 60_000).toISOString(), ended_at: null, starter: { id: 'ac1', full_name: '[AC]' },
    started_role: 'ALARM_CENTER', stopper: null, stop_reason: null, note: null, points_recorded: 0, gap_intervals: 0,
  }
  const open = () => {
    current = detail({ workflow: 'ALARM_REVIEW', submitted_at: new Date().toISOString() })
    routes['GET /v1/cases/c1/attachments'] = () => ok([])
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
  }

  it('a draft cannot confirm a monitor yet', async () => {
    window.history.pushState({}, '', '/site-medic?case=c1')
    render(<App />)
    expect(await screen.findByText('Konfirmasi monitor pasien tersedia setelah kasus dikirim ke Alarm Center.')).toBeInTheDocument()
    expect(sent('GET', '/v1/cases/c1/vital-panel')).toHaveLength(0)
  })

  it('confirms the only monitor on the vessel', async () => {
    let s: unknown = null
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session: s, recordings: [], monitors: [monitor], config })
    routes['POST /v1/cases/c1/monitor-sessions'] = () => ((s = session), ok(session, 201))
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Konfirmasi monitor terpasang pada pasien' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/monitor-sessions').map((c) => c.body)).toEqual([{ device_id: 'm1', move: false }]))
    expect(await screen.findByRole('button', { name: 'Akhiri sesi monitor' })).toBeInTheDocument()
  })

  it('warns that ending the session stops the running recording', async () => {
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [running], monitors: [monitor], config })
    routes['POST /v1/monitor-sessions/s1/end'] = () => ok({ ...session, ended_at: new Date().toISOString() })
    open()
    expect(await screen.findByText(/Perekaman vital berjalan · sisa 34 menit · jangan lepas monitor/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Akhiri sesi monitor' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Perekaman vital yang sedang berjalan ikut berhenti.')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Akhiri sesi' }))
    await waitFor(() => expect(sent('POST', '/v1/monitor-sessions/s1/end')).toHaveLength(1))
  })

  it('previews unlinked monitor data, then saves the linked values to the assessment (GATEWAY_CONTEC AS-01..03)', async () => {
    const sessionAt = new Date(Date.now() - 120_000).toISOString()
    const at = new Date(Date.now() - 60_000).toISOString()
    const values = (saved: boolean) => [
      { reading_id: 'r-hr', measure_code: 'HR', value: '112', unit: '/min', measured_at: at, saved: saved ? { entered_at: new Date().toISOString(), entered_by_name: '[Site Medic 1]' } : null },
      { reading_id: 'r-sp', measure_code: 'SPO2', value: '96', unit: '%', measured_at: at, saved: null },
    ]
    let state: 'UNLINKED' | 'LINKED' = 'UNLINKED'
    let saved = false
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session: state === 'LINKED' ? session : null, recordings: [], monitors: [monitor], config })
    routes['GET /v1/cases/c1/monitor-feed'] = () =>
      ok({
        state, stale_after_seconds: 300, session_id: state === 'LINKED' ? 's1' : null, session_started_at: state === 'LINKED' ? sessionAt : null,
        monitors: [{ device: monitor, last_received_at: at, linked: state === 'LINKED', values: values(saved) }],
      })
    routes['POST /v1/cases/c1/monitor-sessions'] = () => ((state = 'LINKED'), ok(session, 201))
    routes['POST /v1/cases/c1/import-monitor'] = () =>
      ((saved = true), ok({ status: 'created', observations_created: 1, skipped_already_saved: 0, oldest_measured_at: at, newest_measured_at: at }, 201))
    open()
    // state 2: grey preview, not in the record yet
    const preview = await screen.findByRole('table', { name: 'Pratinjau monitor KPL-1-MON' })
    expect(within(preview).getByRole('row', { name: /Nadi/ })).toHaveTextContent('112 x/mnt')
    expect(within(preview).getAllByText('Belum masuk rekam medis')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Simpan vital ke assessment' })).not.toBeInTheDocument()
    // state 3: confirmed
    await userEvent.click(screen.getByRole('button', { name: 'Konfirmasi monitor terpasang pada pasien' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Simpan vital ke assessment' }))
    await waitFor(() => expect(sent('POST', '/v1/cases/c1/import-monitor').map((c) => c.body)).toEqual([{ monitor_session_id: 's1', mode: 'LATEST_PER_MEASURE' }]))
    // state 4: saved value is marked, the button offers a new point in time
    const linked = await screen.findByRole('table', { name: 'Nilai terbaru monitor KPL-1-MON' })
    expect(await within(linked).findAllByText('Tersimpan')).toHaveLength(1)
    expect(within(linked).getByText(/Terakhir disimpan ke assessment .* oleh \[Site Medic 1\]/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Simpan lagi (titik waktu baru)' })).toBeEnabled()
  })

  it('warns when the monitor data is old (AS-05)', async () => {
    const at = new Date(Date.now() - 12 * 60_000).toISOString()
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [], monitors: [monitor], config })
    routes['GET /v1/cases/c1/monitor-feed'] = () =>
      ok({ state: 'STALE', stale_after_seconds: 300, session_id: 's1', session_started_at: at, monitors: [{ device: monitor, last_received_at: at, linked: true, values: [] }] })
    open()
    expect(await screen.findByText(/Data monitor terakhir 12 menit lalu/)).toBeInTheDocument()
  })

  it('cannot save values measured before the monitor was confirmed (AS-04)', async () => {
    const before = new Date(Date.now() - 60_000).toISOString()
    routes['GET /v1/cases/c1/vital-panel'] = () => ok({ session, recordings: [], monitors: [monitor], config })
    routes['GET /v1/cases/c1/monitor-feed'] = () =>
      ok({ state: 'LINKED', stale_after_seconds: 300, session_id: 's1', session_started_at: new Date().toISOString(), monitors: [{ device: monitor, last_received_at: before, linked: true,
        values: [{ reading_id: 'r1', measure_code: 'HR', value: '90', unit: '/min', measured_at: before, saved: null }] }] })
    open()
    expect(await screen.findByRole('button', { name: 'Simpan vital ke assessment' })).toBeDisabled()
    expect(screen.getByText(/Menunggu nilai yang diukur setelah konfirmasi monitor/)).toBeInTheDocument()
  })
})
