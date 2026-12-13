import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { suggestMeasure } from '../master/gateway'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const admin = {
  access_token: 'tok', token_type: 'Bearer', expires_in: 900,
  user: { id: 'u1', username: 'admin', full_name: '[Admin]' },
  context: { scope_id: 's1', role_code: 'ADMIN', vessel_id: null, vessel_name: null },
  contexts: [],
}
const ok = (data: unknown, meta: unknown = null) =>
  new Response(JSON.stringify({ success: true, request_id: RID, data, meta, error: null }), {
    status: 200, headers: { 'content-type': 'application/json', 'x-request-id': RID },
  })
const vessel = { vessel_id: 'v3', code: 'VSL-003', name: '[Kapal 3]', timezone: 'Asia/Jakarta', status: null, ips: [] }

const monitor = { device_id: 'd1', external_id: 'CMS-7Q2281', model: 'CMS8000', vessel_id: 'v3', vessel_name: '[Kapal 3]', status: null, max_msg_per_min: null }
const elsewhere = { ...monitor, device_id: 'd2', external_id: 'CMS-OTHER', vessel_id: 'v9', vessel_name: '[Kapal 9]' }

let calls: { method: string; path: string; query: string; body: Record<string, unknown> | null }[]
let routes: Record<string, (body: Record<string, unknown> | null) => Response>

beforeEach(() => {
  calls = []
  routes = {
    'POST /v1/auth/refresh': () => ok(admin),
    'GET /v1/gateway/vessels': () => ok([vessel]),
    'PUT /v1/gateway/vessels/v3': (b) => ok({ ...vessel, status: b!.status, ips: b!.ips }),
    'GET /v1/gateway/devices': () => ok([monitor, elsewhere]),
    'GET /v1/gateway/measure-codes': () => ok([{ source_code: '10', measure_code: 'HR', unit: 'bpm' }]),
    'DELETE /v1/gateway/measure-codes/10': () => ok({ deleted: true }),
    'PUT /v1/gateway/measure-codes/7': (b) => ok({ source_code: '7', ...b }),
    'PUT /v1/gateway/measure-codes/9': (b) => ok({ source_code: '9', ...b }),
    'GET /v1/ref-codes': () => ok([{ code: 'HR', label: 'Nadi (x/mnt)' }, { code: 'SPO2', label: 'SpO2 (%)' }]),
    'PUT /v1/gateway/devices/d1': (b) => ok({ ...monitor, ...b }),
    'GET /v1/gateway/review': () =>
      ok([
        { kind: 'ACCEPTED', received_at: '2026-12-11T06:14:03Z', device_external_id: 'CMS-7Q2281', source_event_id: 'MSG-1',
          sender_ip: '203.0.113.45', vessel_code: null, readings: 6, unmapped_codes: ['1', '10', '7', '9'], clock_skew_seconds: -1200,
          unmapped: [{ code: '1', name: '?', unit: '', type: 'ST' }, { code: '10', name: 'PVCs', unit: 'bpm', type: 'NM' },
            { code: '7', name: 'HR', unit: 'bpm', type: 'NM' }, { code: '9', name: 'ST-1', unit: 'mV', type: 'NM' }] },
        { kind: 'DEVICE_IP_MISMATCH', received_at: '2026-12-11T06:16:03Z', device_external_id: 'CMS-7Q2290', source_event_id: 'MSG-2',
          sender_ip: '203.0.113.45', vessel_code: 'VSL-003', readings: null, unmapped_codes: [], unmapped: [], clock_skew_seconds: null },
      ], { next_cursor: null, limit: 200, total: 350 }),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      const text = req.method === 'GET' ? '' : await req.clone().text()
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null
      calls.push({ method: req.method, path: url.pathname, query: url.search.slice(1), body })
      const route = routes[`${req.method} ${url.pathname}`]
      return route ? route(body) : ok([])
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('integrasi perangkat (GATEWAY_CONTEC.md A3, A6)', () => {
  it('registers a vessel public IP; rows come from master data, so there is no add button', async () => {
    window.history.pushState({}, '', '/gateway/vessels')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'VSL-003' }))
    expect(screen.queryByRole('button', { name: /Tambah kapal/ })).not.toBeInTheDocument()
    const ips = screen.getByLabelText('IP publik statis')
    await userEvent.type(ips, '203.0.113.45, 300.1.1.1')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }))
    expect(await screen.findByText('Ada IP yang tidak valid')).toBeInTheDocument()
    await userEvent.clear(ips)
    await userEvent.type(ips, '203.0.113.45, 203.0.113.46')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan perubahan' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ status: 'ACTIVE', ips: ['203.0.113.45', '203.0.113.46'] }),
    )
  })

  it('vessel panel lists only its monitors and allows one with a switch (saved at once)', async () => {
    window.history.pushState({}, '', '/gateway/vessels')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'VSL-003' }))
    const sw = await screen.findByRole('switch', { name: /CMS-7Q2281/ })
    expect(screen.queryByRole('switch', { name: /CMS-OTHER/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Integrasi perangkat' })).getAllByRole('link').map((l) => l.textContent)).toEqual(['Kapal & monitor', 'Kode parameter', 'Tinjauan data perangkat'])
    await userEvent.click(sw)
    await waitFor(() => expect(calls.find((c) => c.path === '/v1/gateway/devices/d1')?.body).toEqual({ status: 'ACTIVE', max_msg_per_min: 120 }))
    await waitFor(() => expect(screen.getByRole('switch', { name: /CMS-7Q2281/ })).toBeChecked())
    expect(screen.getByText(/Kapal belum aktif di gateway/)).toBeInTheDocument()
  })

  it('review lists accepted and refused messages with counts, never vital values', async () => {
    window.history.pushState({}, '', '/gateway/review')
    render(<App />)
    const table = await screen.findByRole('table', { name: 'Kiriman perangkat terbaru' })
    const accepted = await within(table).findByRole('row', { name: /CMS-7Q2281/ })
    expect(accepted).toHaveTextContent('Diterima')
    expect(accepted).toHaveTextContent('4 kode')
    expect(accepted).toHaveTextContent('-20 menit · tidak sinkron')
    expect(within(table).getByRole('row', { name: /CMS-7Q2290/ })).toHaveTextContent('IP tidak cocok')
    expect(screen.getByText('2 terbaru dari 350')).toBeInTheDocument()
  })

  it('review searches and filters on the server, and the detail maps an unknown code', async () => {
    window.history.pushState({}, '', '/gateway/review')
    render(<App />)
    await screen.findByRole('table', { name: 'Kiriman perangkat terbaru' })
    await userEvent.type(screen.getByRole('searchbox'), 'CONTEC1')
    await userEvent.selectOptions(screen.getByLabelText('Hasil'), 'ACCEPTED')
    await waitFor(() => expect(calls.some((c) => c.path === '/v1/gateway/review' && c.query === 'limit=200&q=CONTEC1&kind=ACCEPTED')).toBe(true))
    const row = await screen.findByRole('row', { name: /CMS-7Q2281/ })
    await userEvent.click(within(row).getAllByRole('button')[0])
    const detail = within(await screen.findByRole('table', { name: 'Kode tak dikenal' }))
    expect(detail.getByRole('row', { name: /PVCs/ })).toHaveTextContent('bpm')
    expect(detail.getByRole('row', { name: /PVCs/ })).toHaveTextContent('Dipetakan') // code 10 already mapped
    expect(detail.getByRole('row', { name: /^1 \?/ })).toHaveTextContent('Gelombang') // ST, no dropdown
    const hr = detail.getByLabelText('Parameter MEDSA untuk kode 7')
    expect(hr).toHaveValue('HR') // suggested from the monitor name
    expect(detail.getByLabelText('Parameter MEDSA untuk kode 9')).toHaveValue('') // ST-1: not guessed
    await userEvent.selectOptions(detail.getByLabelText('Parameter MEDSA untuk kode 9'), 'SPO2')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan pemetaan (2)' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
        ['/v1/gateway/measure-codes/7', { measure_code: 'HR', unit: 'bpm' }],
        ['/v1/gateway/measure-codes/9', { measure_code: 'SPO2', unit: 'mV' }],
      ]),
    )
    expect(await screen.findByText('2 kode dipetakan. Berlaku untuk kiriman berikutnya.')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/gateway/review') // no redirect
  })

  it('code list shows the measure by the same name as the dropdown', async () => {
    window.history.pushState({}, '', '/gateway/codes')
    render(<App />)
    const row = await screen.findByRole('row', { name: /bpm/ })
    await waitFor(() => expect(row).toHaveTextContent('Nadi (x/mnt)HR'))
    await userEvent.click(within(row).getByRole('button', { name: /^Aksi/ })) // row menu "⋯", no need to open the panel
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hapus pemetaan' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Hapus pemetaan' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/v1/gateway/measure-codes/10')).toBe(true))
  })

  it('suggests a MEDSA measure only for unambiguous monitor names', () => {
    expect(['HR', 'SpO2', 'Resp', 'TEMP1', 'NIBP-S', 'NIBP_D', 'PVCs', 'ST-1', '?'].map(suggestMeasure)).toEqual([
      'HR', 'SPO2', 'RR', 'TEMP', 'BP_SYS', 'BP_DIA', '', '', '',
    ])
  })
})
