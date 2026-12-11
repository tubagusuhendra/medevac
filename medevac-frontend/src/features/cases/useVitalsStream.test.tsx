import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useVitalsStream } from './useVitalsStream'

/** A controllable text/event-stream response. */
function sse() {
  let push: (s: string) => void = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      push = (s) => c.enqueue(new TextEncoder().encode(s))
    },
  })
  return { response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }), push: (s: string) => push(s) }
}

function Probe({ caseId }: { caseId: string }) {
  return <p>{useVitalsStream(caseId) ? 'live' : 'polling'}</p>
}

afterEach(() => vi.unstubAllGlobals())

describe('useVitalsStream (SSE)', () => {
  it('goes live on ready and refetches the case vital queries on a vitals event, one stream for many users', async () => {
    const stream = sse()
    const fetch = vi.fn(async () => stream.response)
    vi.stubGlobal('fetch', fetch)
    const qc = new QueryClient()
    const spy = vi.spyOn(qc, 'invalidateQueries')
    render(
      <QueryClientProvider client={qc}>
        <Probe caseId="c1" />
        <Probe caseId="c1" />
      </QueryClientProvider>,
    )
    expect(screen.getAllByText('polling')).toHaveLength(2)
    stream.push('event: ready\ndata: {}\n\n')
    expect(await screen.findAllByText('live')).toHaveLength(2)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(new URL((fetch.mock.calls[0] as unknown as [Request])[0].url).pathname).toBe('/v1/cases/c1/vitals/stream')
    stream.push(': keepalive\n\n')
    stream.push('event: vit')
    stream.push('als\ndata: {}\n\n') // split across chunks
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['cases', 'monitor-feed', 'c1'] }))
    expect(spy).toHaveBeenCalledWith({ queryKey: ['cases', 'vital-panel', 'c1'] })
  })

  it('stays on polling when the stream is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe caseId="c2" />
      </QueryClientProvider>,
    )
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByText('polling')).toBeInTheDocument()
  })
})
