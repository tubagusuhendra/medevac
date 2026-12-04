import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, unwrap, unwrapPage } from '../../api/client'
import type { components } from '../../api/schema'

export type CaseOut = components['schemas']['CaseOut']
export type IntakeOut = components['schemas']['IntakeOut']
export type IntakeIn = components['schemas']['IntakeIn']
export type CaseStatus = CaseOut['operational_status']
export type CaseActionIn = components['schemas']['CaseActionIn']
export type PositionOut = components['schemas']['PositionOut']
export type OnDuty = components['schemas']['OnDutyOut']
export type Assignment = components['schemas']['AssignmentOut']
export type CaseDetail = components['schemas']['CaseDetailOut']
export type CaseUpdateIn = components['schemas']['CaseUpdateIn']
export type WorkLogIn = components['schemas']['WorkLogIn']

// Tahap 1 refreshes screens by polling 5–10 s (TECHNICAL.md §10).
const POLL_MS = 10_000

export const keys = {
  cases: (status: CaseStatus | '', q: string) => ['cases', status, q] as const,
  intakes: ['intake-reports', 'unlinked'] as const,
}

const PAGE_SIZE = 50

/**
 * Case queue with cursor paging, `rows` flattened newest first. Later pages load on "Muat lebih banyak".
 * Every 10 s poll refetches ALL loaded pages one after another (TanStack Query: an infinite query
 * refetches from the first page so cursors stay valid), so poll cost grows linearly with pages loaded.
 * Measured on 50k cases: 5 pages ~57 ms and 107 KB per poll, 40 pages ~528 ms and 853 KB.
 * shortcut: fine while operators rarely load more than ~10 pages; if that changes, poll only the
 * first page separately and merge, or cap loaded pages with `maxPages`.
 */
export function useCases(status: CaseStatus | '', q: string) {
  const query = useInfiniteQuery({
    queryKey: keys.cases(status, q),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrapPage(
        api.GET('/v1/cases', {
          params: { query: { status: status ? [status] : undefined, q: q || undefined, limit: PAGE_SIZE, cursor: pageParam } },
        }),
      ),
    getNextPageParam: (last) => last.next,
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  })
  const rows = useMemo(() => dedupe(query.data?.pages.flatMap((p) => p.rows) ?? []), [query.data])
  return { ...query, rows }
}

/** New cases arrive while paging, so a row can appear on two pages; keep the first occurrence. */
function dedupe<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>()
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id))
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
  const query = useInfiniteQuery({
    queryKey: keys.intakes,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrapPage(api.GET('/v1/intake-reports', { params: { query: { unlinked: true, limit: PAGE_SIZE, cursor: pageParam } } })),
    getNextPageParam: (last) => last.next,
    refetchInterval: POLL_MS,
    enabled,
  })
  const rows = useMemo(() => dedupe(query.data?.pages.flatMap((p) => p.rows) ?? []), [query.data])
  return { ...query, rows }
}

export function useVessels(phone?: string) {
  return useQuery({
    queryKey: ['vessels', phone ?? ''],
    queryFn: () => unwrap(api.GET('/v1/vessels', { params: { query: { phone } } })),
    staleTime: phone ? 0 : 5 * 60_000,
  })
}

/** Option list of one `ref_codes` group (e.g. COMPANY), ordered by the backend. */
export function useRefCodes(group: string) {
  return useQuery({
    queryKey: ['ref-codes', group],
    queryFn: () => unwrap(api.GET('/v1/ref-codes', { params: { query: { group } } })),
    staleTime: 30 * 60_000,
  })
}

/** Referral hospitals (master data) for "Hospital Destination". */
export function useFacilities() {
  return useQuery({
    queryKey: ['referral-facilities'],
    queryFn: () => unwrap(api.GET('/v1/referral-facilities')),
    staleTime: 30 * 60_000,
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

export function useRecordPosition() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ caseId, lat, lon, measuredAt }: { caseId: string; lat: string; lon: string; measuredAt: string | null }) =>
      unwrap(
        api.POST('/v1/cases/{case_id}/position', {
          params: { path: { case_id: caseId } },
          body: { lat, lon, measured_at: measuredAt, time_source: measuredAt ? 'REPORTED' : null },
        }),
      ),
    // Detail (position) and history (POSITION_RECORDED) both change.
    onSettled: (_d, _e, v) =>
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'cases' && q.queryKey[2] === v.caseId }),
  })
}

export function useOnDuty(vesselId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['doctors', 'on-duty', vesselId],
    queryFn: () => unwrap(api.GET('/v1/doctors/on-duty', { params: { query: { vessel_id: vesselId } } })),
    enabled,
    refetchInterval: POLL_MS, // who is busy changes while the form is open
  })
}

export function useCaseAssignments(caseId: string) {
  return useQuery({
    queryKey: ['cases', 'assignments', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/doctor-assignments', { params: { path: { case_id: caseId } } })),
    refetchInterval: POLL_MS,
  })
}

/** Assign or reassign; the queue, the case and its history all change, so refresh all of them. */
export function useAssignDoctor(caseId: string) {
  const qc = useQueryClient()
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['cases'] }),
      qc.invalidateQueries({ queryKey: ['doctors'] }),
    ])
  const assign = useMutation({
    mutationFn: (doctorId: string) =>
      unwrap(api.POST('/v1/cases/{case_id}/doctor-assignments', { params: { path: { case_id: caseId } }, body: { doctor_id: doctorId } })),
    onSettled: refresh,
  })
  const reassign = useMutation({
    mutationFn: (v: { assignmentId: string; doctorId: string; reason: string }) =>
      unwrap(
        api.POST('/v1/doctor-assignments/{assignment_id}/actions', {
          params: { path: { assignment_id: v.assignmentId } },
          body: { action: 'REASSIGN', reason: v.reason, replacement_doctor_id: v.doctorId },
        }),
      ),
    onSettled: refresh,
  })
  return { assign, reassign }
}

type Priority = 'P1' | 'P2' | 'P3' | 'P4'

export function useOpenCase() {
  const invalidate = useInvalidateQueue()
  return useMutation({
    mutationFn: ({ intakeId, vesselId, claim, priority }: { intakeId: string; vesselId: string | null; claim: boolean; priority?: Priority | null }) =>
      unwrap(
        api.POST('/v1/cases', {
          body: { intake_report_id: intakeId, vessel_id: vesselId, claim, ...(priority ? { priority_code: priority } : {}) },
        }),
      ),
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
              priority_code: newCase.priority as 'P1' | 'P2' | 'P3' | 'P4' | null,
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

// ---------------------------------------------------------------- web flow (HANDOFF §5, §7)

/** Detail, timeline, work log and audit of one case: every key starts ['cases', <kind>, id]. */
function useInvalidateCase() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['cases'] })
}

export function useCreateDraft() {
  const invalidate = useInvalidateCase()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/v1/cases/drafts')),
    onSettled: invalidate,
  })
}

export function useUpdateCase() {
  const invalidate = useInvalidateCase()
  return useMutation({
    mutationFn: ({ caseId, body }: { caseId: string; body: CaseUpdateIn }) =>
      unwrap(api.PATCH('/v1/cases/{case_id}', { params: { path: { case_id: caseId } }, body })),
    onSettled: invalidate,
  })
}

export function useDeleteDraft() {
  const invalidate = useInvalidateCase()
  return useMutation({
    mutationFn: (caseId: string) => unwrap(api.DELETE('/v1/cases/{case_id}', { params: { path: { case_id: caseId } } })),
    onSettled: invalidate,
  })
}

export function useWorkLogs(caseId: string | null) {
  return useQuery({
    queryKey: ['cases', 'work-logs', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/work-logs', { params: { path: { case_id: caseId! } } })),
    enabled: !!caseId,
    refetchInterval: POLL_MS,
  })
}

export function useAddWorkLog() {
  const invalidate = useInvalidateCase()
  return useMutation({
    mutationFn: ({ caseId, body }: { caseId: string; body: WorkLogIn }) =>
      unwrap(api.POST('/v1/cases/{case_id}/work-logs', { params: { path: { case_id: caseId } }, body })),
    onSettled: invalidate,
  })
}

export function useCaseAudit(caseId: string | null) {
  return useQuery({
    queryKey: ['cases', 'audit', caseId],
    queryFn: () => unwrap(api.GET('/v1/cases/{case_id}/audit', { params: { path: { case_id: caseId! } } })),
    enabled: !!caseId,
  })
}
