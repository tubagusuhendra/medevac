import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'

export type MyCase = components['schemas']['MyCaseOut']
export type DoctorAction = 'ACCEPT' | 'DECLINE' | 'START_CONSULT' | 'COMPLETE'

// Same 10 s polling as the queue (TECHNICAL.md §10): a new assignment should show up on its own.
const POLL_MS = 10_000

export function useMyCases() {
  return useQuery({
    queryKey: ['doctor', 'my-cases'],
    queryFn: () => unwrap(api.GET('/v1/doctors/me/cases')),
    refetchInterval: POLL_MS,
  })
}

export function useRespond() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { assignmentId: string; action: DoctorAction; reason?: string }) =>
      unwrap(
        api.POST('/v1/doctor-assignments/{assignment_id}/actions', {
          params: { path: { assignment_id: v.assignmentId } },
          body: { action: v.action, reason: v.reason ?? null },
        }),
      ),
    onSettled: () =>
      Promise.all([qc.invalidateQueries({ queryKey: ['doctor'] }), qc.invalidateQueries({ queryKey: ['cases'] })]),
  })
}
