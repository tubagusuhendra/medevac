import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'

export type CaseOut = components['schemas']['CaseOut']
export type IntakeOut = components['schemas']['IntakeOut']
export type IntakeIn = components['schemas']['IntakeIn']
export type CaseStatus = CaseOut['operational_status']
export type CaseActionIn = components['schemas']['CaseActionIn']

// Tahap 1 refreshes screens by polling 5–10 s (TECHNICAL.md §10).
const POLL_MS = 10_000

export const keys = {
  cases: (status: CaseStatus | '', q: string) => ['cases', status, q] as const,
  intakes: ['intake-reports', 'unlinked'] as const,
}

export function useCases(status: CaseStatus | '', q: string) {
  return useQuery({
    queryKey: keys.cases(status, q),
    queryFn: () =>
      unwrap(
        api.GET('/v1/cases', {
          // shortcut: first 100 only; add "load more" with meta.next_cursor when queues grow.
          params: { query: { status: status ? [status] : undefined, q: q || undefined, limit: 100 } },
        }),
      ),
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  })
}

export function useCase(caseId: string | null) {
  return useQuery({
    queryKey: ['cases', 'detail', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}', { params: { path: { case_id: caseId! } } })),
    enabled: !!caseId,
    refetchInterval: POLL_MS,
  })
}

export function useCaseEvents(caseId: string | null) {
  return useQuery({
    queryKey: ['cases', 'events', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/events', { params: { path: { case_id: caseId! } } })),
    enabled: !!caseId,
    refetchInterval: POLL_MS,
  })
}

export function useUnlinkedIntakes(enabled: boolean) {
  return useQuery({
    queryKey: keys.intakes,
    queryFn: () =>
      unwrap(api.GET('/v1/intake-reports', { params: { query: { unlinked: true, limit: 100 } } })),
    refetchInterval: POLL_MS,
    enabled,
  })
}

export function useVessels(phone?: string) {
  return useQuery({
    queryKey: ['vessels', phone ?? ''],
    queryFn: () => unwrap(api.GET('/v1/vessels', { params: { query: { phone } } })),
    staleTime: phone ? 0 : 5 * 60_000,
  })
}

export function usePriorities() {
  return useQuery({
    queryKey: ['ref-codes', 'PRIORITY'],
    queryFn: () => unwrap(api.GET('/v1/ref-codes', { params: { query: { group: 'PRIORITY' } } })),
    staleTime: 30 * 60_000,
  })
}

function useInvalidateQueue() {
  const qc = useQueryClient()
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['cases'] }),
      qc.invalidateQueries({ queryKey: keys.intakes }),
    ])
}

export function useCaseAction() {
  const invalidate = useInvalidateQueue()
  return useMutation({
    mutationFn: ({ caseId, body }: { caseId: string; body: CaseActionIn }) =>
      unwrap(api.POST('/v1/cases/{case_id}/actions', { params: { path: { case_id: caseId } }, body })),
    onSettled: invalidate,
  })
}

export function useOpenCase() {
  const invalidate = useInvalidateQueue()
  return useMutation({
    mutationFn: ({ intakeId, vesselId, claim }: { intakeId: string; vesselId: string | null; claim: boolean }) =>
      unwrap(api.POST('/v1/cases', { body: { intake_report_id: intakeId, vessel_id: vesselId, claim } })),
    onSettled: invalidate,
  })
}

export type PhoneIntake = {
  intake: IntakeIn
  /** New case from this report, or null when linking to `intake.case_id`. */
  newCase: { vesselId: string | null; priority: string | null } | null
  claim: boolean
  idempotencyKey: string
}

/**
 * Save the call, then open or claim the case. Steps are separate requests: if a later step fails,
 * the report is already stored and shows in the queue as unlinked, so nothing is lost.
 */
export function useRecordCall() {
  const invalidate = useInvalidateQueue()
  return useMutation({
    mutationFn: async ({ intake, newCase, claim, idempotencyKey }: PhoneIntake) => {
      const report = await unwrap(
        api.POST('/v1/intake-reports', {
          body: intake,
          params: { header: { 'Idempotency-Key': idempotencyKey } },
        }),
      )
      if (newCase) {
        return unwrap(
          api.POST('/v1/cases', {
            body: {
              intake_report_id: report.id,
              vessel_id: newCase.vesselId,
              priority_code: newCase.priority,
              claim,
            },
          }),
        )
      }
      if (claim && intake.case_id) {
        return unwrap(
          api.POST('/v1/cases/{case_id}/actions', {
            params: { path: { case_id: intake.case_id } },
            body: { action: 'CLAIM' },
          }),
        )
      }
      return null
    },
    onSettled: invalidate,
  })
}
