/**
 * The only way to call the API (CLAUDE.md: no manual fetch). Access token lives in memory;
 * the refresh token is an httpOnly cookie the browser sends to /v1/auth only (rule 4).
 */
import createClient, { type Middleware } from 'openapi-fetch'
import type { components, paths } from './schema'
import { uuid } from '../lib/uuid'

export type SessionOut = components['schemas']['SessionOut']
export type ContextOut = components['schemas']['ContextOut']
type ErrorBody = components['schemas']['ErrorBody']

/** Domain error carrying the stable code and the request_id shown in error toasts. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId: string

  constructor(status: number, body: ErrorBody | null | undefined, requestId: string) {
    super(body?.message ?? 'Permintaan gagal')
    this.status = status
    this.code = body?.code ?? 'HTTP_ERROR'
    this.requestId = requestId
  }
}

let accessToken: string | null = null
let onSessionLost: () => void = () => {}

export function setAccessToken(token: string | null): void {
  accessToken = token
}

export function setOnSessionLost(fn: () => void): void {
  onSessionLost = fn
}

const XHR = { 'X-Requested-With': 'fetch' } // CSRF guard required by /auth/refresh and /auth/logout

export const api = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_BASE_URL,
  credentials: 'include',
  fetch: (req) => globalThis.fetch(req), // resolve at call time (lets tests stub fetch)
})

// Single-flight: concurrent 401s share one refresh call (TECHNICAL.md §3 "Alur FE").
let refreshing: Promise<SessionOut | null> | null = null

export function refreshSession(): Promise<SessionOut | null> {
  refreshing ??= api
    .POST('/v1/auth/refresh', { headers: XHR })
    .then(({ data }) => {
      setAccessToken(data?.data?.access_token ?? null)
      return data?.data ?? null
    })
    .catch(() => null)
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

const NO_RETRY = ['/v1/auth/login', '/v1/auth/refresh', '/v1/auth/logout']

// The body of a sent Request is consumed, so keep an unsent clone to replay after refresh.
const pending = new Map<string, Request>()

const auth: Middleware = {
  onRequest({ request, id, schemaPath }) {
    request.headers.set('X-Request-ID', uuid())
    if (accessToken) request.headers.set('Authorization', `Bearer ${accessToken}`)
    if (!NO_RETRY.includes(schemaPath)) pending.set(id, request.clone())
    return request
  },
  async onResponse({ response, id, schemaPath }) {
    const replay = pending.get(id)
    pending.delete(id)
    if (response.status !== 401 || !replay || NO_RETRY.includes(schemaPath)) return response
    const session = await refreshSession()
    if (!session?.access_token) {
      onSessionLost()
      return response
    }
    replay.headers.set('Authorization', `Bearer ${session.access_token}`)
    replay.headers.set('X-Request-ID', uuid())
    return globalThis.fetch(replay)
  },
  onError({ id }) {
    pending.delete(id)
  },
}
api.use(auth)

type Envelope<T> = { data?: T | null; error?: ErrorBody | null; request_id: string }

/** Unwrap ApiResponse: return `data` or throw ApiError with code + request_id. */
export async function unwrap<T>(
  call: Promise<{ data?: Envelope<T>; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call
  const env = (data ?? error) as Envelope<T> | undefined
  const requestId = env?.request_id ?? response.headers.get('x-request-id') ?? '-'
  if (!response.ok || !data) throw new ApiError(response.status, env?.error, requestId)
  return data.data as T
}

type PageEnvelope<T> = Envelope<T[]> & { meta?: { next_cursor?: string | null; total?: number | null; counts?: Record<string, number> | null } | null }

/** One page of a cursor list. `total`/`counts` come only with the first page (no `cursor`). */
export type Page<T> = { rows: T[]; next: string | undefined; total: number | undefined; counts: Record<string, number> | undefined }

/** Like `unwrap` for cursor-paged lists: rows plus the cursor of the next page (undefined = last). */
export async function unwrapPage<T>(
  call: Promise<{ data?: PageEnvelope<T>; error?: unknown; response: Response }>,
): Promise<Page<T>> {
  const { data, error, response } = await call
  const env = (data ?? error) as PageEnvelope<T> | undefined
  const requestId = env?.request_id ?? response.headers.get('x-request-id') ?? '-'
  if (!response.ok || !data) throw new ApiError(response.status, env?.error, requestId)
  const m = data.meta
  return { rows: data.data ?? [], next: m?.next_cursor ?? undefined, total: m?.total ?? undefined, counts: m?.counts ?? undefined }
}

export const XHR_HEADERS = XHR
