import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { api } from '../../api/client'

/** One stream per case however many cards use it; closed when the last one unmounts. */
type Shared = { users: number; live: boolean; stop: AbortController; listeners: Set<() => void> }
const streams = new Map<string, Shared>()

/** Server-Sent Events of `GET /v1/cases/{id}/vitals/stream`: "vital data of this case changed".
 * Read through the generated client (token + refresh like every call; EventSource cannot send the
 * Authorization header). On `vitals` the case's vital queries refetch; while the stream is up the
 * screens poll slowly, when it is down they fall back to the old polling. */
export function useVitalsStream(caseId: string): boolean {
  const qc = useQueryClient()
  useEffect(() => {
    let s = streams.get(caseId)
    if (!s) {
      s = { users: 0, live: false, stop: new AbortController(), listeners: new Set() }
      streams.set(caseId, s)
      run(caseId, qc, s)
    }
    s.users++
    return () => {
      if (--s.users === 0) {
        s.stop.abort()
        streams.delete(caseId)
      }
    }
  }, [caseId, qc])
  return useSyncExternalStore(
    (cb) => {
      const s = streams.get(caseId)
      s?.listeners.add(cb)
      return () => s?.listeners.delete(cb)
    },
    () => streams.get(caseId)?.live ?? false,
  )
}

function setLive(s: Shared, live: boolean) {
  if (s.live === live) return
  s.live = live
  s.listeners.forEach((l) => l())
}

function run(caseId: string, qc: QueryClient, s: Shared): void {
  const refetch = () => {
    for (const k of ['vital-panel', 'monitor-feed', 'monitor-waveforms', 'monitor-trend', 'observations', 'history']) void qc.invalidateQueries({ queryKey: ['cases', k, caseId] })
  }
  async function once(): Promise<void> {
    const { response } = await api.GET('/v1/cases/{case_id}/vitals/stream', { params: { path: { case_id: caseId } }, parseAs: 'stream', signal: s.stop.signal })
    if (!response.ok || !response.body) throw new Error(`stream ${response.status}`)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      buf += value
      let cut: number
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const event = /^event: (\w+)/m.exec(buf.slice(0, cut))?.[1]
        buf = buf.slice(cut + 2)
        if (event === 'ready') setLive(s, true)
        if (event === 'vitals') refetch()
      }
    }
  }
  void (async () => {
    let wait = 1000
    while (!s.stop.signal.aborted) {
      try {
        await once() // the server ends the stream every few minutes: reconnect right away
        wait = 1000
      } catch {
        if (s.stop.signal.aborted) return
        wait = Math.min(wait * 2, 30_000)
      }
      setLive(s, false)
      refetch() // anything missed while disconnected
      await new Promise((r) => setTimeout(r, wait))
    }
  })()
}
