import { useQuery } from '@tanstack/react-query'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'

export type MyCase = components['schemas']['MyCaseOut']

// Same 10 s polling as the queue (TECHNICAL.md §10): a new assignment should show up on its own.
const POLL_MS = 10_000

export function useMyCases() {
  return useQuery({
    queryKey: ['doctor', 'my-cases'],
    queryFn: () => unwrap(api.GET('/v1/doctors/me/cases')),
    refetchInterval: POLL_MS,
  })
}
