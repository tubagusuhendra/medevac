import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCases } from './api'

const RID = '01a22bd7-96c9-7d50-ae68-058daff6b8a9'
const row = (n: number) => ({
  id: `c${n}`,
  case_no: `MDS-2026-${String(n).padStart(6, '0')}`,
  vessel: null,
  priority_code: null,
  operational_status: 'IN_PROGRESS',
  pic: null,
  related_case_id: null,
  reported_at: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
})
const body = (rows: unknown[], next: string | null) =>
  new Response(JSON.stringify({ success: true, request_id: RID, data: rows, meta: { next_cursor: next, limit: 2 }, error: null }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
const cursorOf = (req: Request) => new URL(req.url).searchParams.get('cursor')

let requests: string[]
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const cur = cursorOf(req)
      requests.push(cur ?? 'first')
      return cur === 'p2' ? body([row(3), row(4)], 'p3') : cur === 'p3' ? body([row(5)], null) : body([row(1), row(2)], 'p2')
    }),
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)

describe('useCases paging', () => {
  it('a poll refetches every loaded page in order, so its cost grows with pages loaded', async () => {
    const { result } = renderHook(() => useCases('', ''), { wrapper: wrap })
    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    await act(() => result.current.fetchNextPage())
    await act(() => result.current.fetchNextPage())
    await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']))
    expect(requests).toEqual(['first', 'p2', 'p3'])

    requests.length = 0
    await act(() => vi.advanceTimersByTimeAsync(10_500)) // one polling tick
    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    expect(requests).toEqual(['first', 'p2', 'p3']) // documents the linear cost measured on the API
    expect(result.current.rows).toHaveLength(5) // loaded pages stay on screen
  })

  it('a new case at the top shows up after a poll, without losing loaded pages or duplicating rows', async () => {
    const { result } = renderHook(() => useCases('', ''), { wrapper: wrap })
    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    await act(() => result.current.fetchNextPage())
    await waitFor(() => expect(result.current.rows).toHaveLength(4))

    // c9 is new, so every row slides down by one: c2 moves to page 2 and c1 stays visible on page 1.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => (cursorOf(req) === 'p2' ? body([row(2), row(3)], 'p3') : body([row(9), row(1)], 'p2'))),
    )
    await act(() => vi.advanceTimersByTimeAsync(10_500))
    await waitFor(() => expect(result.current.rows[0].id).toBe('c9'))
    const ids = result.current.rows.map((r) => r.id)
    expect(ids).toEqual(['c9', 'c1', 'c2', 'c3'])
    expect(new Set(ids).size).toBe(ids.length)
  })
})
