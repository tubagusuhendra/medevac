import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { api, refreshSession, setAccessToken, unwrap } from '../../api/client'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const ctx = (role: string, vessel: string | null) => ({
  scope_id: crypto.randomUUID(),
  role_code: role,
  vessel_id: vessel ? crypto.randomUUID() : null,
  vessel_name: vessel,
})
const session = (contexts: ReturnType<typeof ctx>[], chosen = contexts.length === 1) => ({
  access_token: 'tok',
  token_type: 'Bearer',
  expires_in: 900,
  user: { id: crypto.randomUUID(), username: 'alarm1', full_name: '[Operator 1]' },
  context: chosen ? contexts[0] : null,
  contexts,
})
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': RID },
  })
const ok = (data: unknown) => json(200, { success: true, request_id: RID, data, meta: null, error: null })
const fail = (status: number, code: string, message: string) =>
  json(status, { success: false, request_id: RID, data: null, meta: null, error: { code, message, details: [] } })

type Route = (req: Request) => Response | Promise<Response>
let routes: Record<string, Route>
const calls: Request[] = []

beforeEach(() => {
  calls.length = 0
  setAccessToken(null)
  window.history.pushState({}, '', '/')
  routes = { '/v1/auth/refresh': () => fail(401, 'UNAUTHENTICATED', 'Belum login') }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request) => {
      calls.push(input)
      const route = routes[new URL(input.url).pathname]
      return route ? route(input) : fail(404, 'NOT_FOUND', 'x')
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('login flow', () => {
  it('imported account must change its default password first, then enters the app', async () => {
    const first = session([ctx('ALARM_CENTER', null)])
    routes['/v1/auth/login'] = () => ok({ ...first, user: { ...first.user, must_change_password: true } })
    routes['/v1/auth/password'] = () => ok(first)
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Username'), 'alarm1')
    await userEvent.type(screen.getByLabelText('Password'), 'awal-dari-admin')
    await userEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    expect(await screen.findByRole('heading', { name: 'Ganti password' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Alarm Center' })).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Password sekarang'), 'awal-dari-admin')
    await userEvent.type(screen.getByLabelText('Password baru'), 'sandi-baru-123')
    await userEvent.type(screen.getByLabelText('Ulangi password baru'), 'sandi-lain-123')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan password' }))
    expect(await screen.findByText('Tidak sama dengan password baru')).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('Ulangi password baru'))
    await userEvent.type(screen.getByLabelText('Ulangi password baru'), 'sandi-baru-123')
    await userEvent.click(screen.getByRole('button', { name: 'Simpan password' }))
    expect(await screen.findByRole('link', { name: 'Alarm Center' })).toBeInTheDocument()
    const sent = calls.find((c) => new URL(c.url).pathname === '/v1/auth/password')
    expect(await sent?.clone().json()).toEqual({ old_password: 'awal-dari-admin', new_password: 'sandi-baru-123' })
  })

  it('single context goes straight to the app', async () => {
    routes['/v1/auth/login'] = () => ok(session([ctx('ALARM_CENTER', null)]))
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Username'), 'alarm1')
    await userEvent.type(screen.getByLabelText('Password'), 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    expect(await screen.findByText('Alarm Center, semua kapal')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Alarm Center' })).toBeInTheDocument()
  })

  it('profile menu top right opens with the role and signs out', async () => {
    routes['/v1/auth/login'] = () => ok(session([ctx('ALARM_CENTER', null)]))
    routes['/v1/auth/logout'] = () => ok(null)
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Username'), 'alarm1')
    await userEvent.type(screen.getByLabelText('Password'), 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    const chip = await screen.findByRole('button', { name: /Menu profil/ })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menuitem', { name: 'Keluar' })).not.toBeInTheDocument()
    await userEvent.click(chip)
    expect(within(screen.getByRole('menu', { name: 'Profil' })).getByText(/Alarm Center · semua kapal/)).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await userEvent.click(chip)
    await userEvent.click(screen.getByRole('menuitem', { name: 'Keluar' }))
    expect(await screen.findByLabelText('Username')).toBeInTheDocument()
    expect(calls.some((c) => new URL(c.url).pathname === '/v1/auth/logout')).toBe(true)
  })

  it('multiple contexts ask to choose, then open the chosen role', async () => {
    const contexts = [ctx('ALARM_CENTER', null), ctx('VIEWER', '[Kapal 2]')]
    routes['/v1/auth/login'] = () => ok(session(contexts, false))
    routes['/v1/auth/context'] = () => ok({ ...session(contexts, false), context: contexts[1] })
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Username'), 'u')
    await userEvent.type(screen.getByLabelText('Password'), 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    await userEvent.click(await screen.findByRole('button', { name: /Viewer Pertamina/ }))
    expect(await screen.findByText('Viewer Pertamina, [Kapal 2]')).toBeInTheDocument()
  })

  it('shows the server message and request_id on failure', async () => {
    routes['/v1/auth/login'] = () => fail(401, 'INVALID_CREDENTIALS', 'Username atau password salah')
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Username'), 'u')
    await userEvent.type(screen.getByLabelText('Password'), 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Username atau password salah')
    expect(alert).toHaveTextContent(RID)
  })

  it('validates empty fields without calling the API', async () => {
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Masuk' }))
    expect(screen.getByText('Isi username')).toBeInTheDocument()
    expect(calls.some((r) => r.url.endsWith('/v1/auth/login'))).toBe(false)
  })

  it('restores the session from the refresh cookie on reload', async () => {
    // Any role works for this check; Site Medic would be redirected to its own home screen, which
    // does not show the "role, vessel" line, so use a role that stays on the desktop frame.
    routes['/v1/auth/refresh'] = () => ok(session([ctx('VIEWER', '[Kapal 1]')]))
    render(<App />)
    expect(await screen.findByText('Viewer Pertamina, [Kapal 1]')).toBeInTheDocument()
    const refresh = calls.find((r) => r.url.endsWith('/v1/auth/refresh'))!
    expect(refresh.headers.get('X-Requested-With')).toBeTruthy()
    expect(refresh.credentials).toBe('include')
  })
})

describe('api client', () => {
  it('concurrent refreshes share one request', async () => {
    let n = 0
    routes['/v1/auth/refresh'] = () => {
      n += 1
      return ok(session([ctx('VIEWER', null)]))
    }
    await Promise.all([refreshSession(), refreshSession(), refreshSession()])
    expect(n).toBe(1)
  })

  it('a 401 triggers one refresh and replays the request with the new token', async () => {
    setAccessToken('old')
    routes['/v1/auth/refresh'] = () => ok({ ...session([ctx('VIEWER', null)]), access_token: 'new' })
    routes['/v1/auth/me'] = (req) =>
      req.headers.get('Authorization') === 'Bearer new'
        ? ok(session([ctx('VIEWER', null)]))
        : fail(401, 'UNAUTHENTICATED', 'expired')
    const me = await unwrap(api.GET('/v1/auth/me'))
    expect(me.user.username).toBe('alarm1')
    await waitFor(() => expect(calls.filter((r) => r.url.endsWith('/me'))).toHaveLength(2))
  })

  it('never writes tokens to web storage', async () => {
    routes['/v1/auth/refresh'] = () => ok(session([ctx('VIEWER', null)]))
    await refreshSession()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })
})
