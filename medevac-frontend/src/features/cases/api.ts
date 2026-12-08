import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, unwrap, unwrapPage } from '../../api/client'
import type { components } from '../../api/schema'

export type CaseOut = components['schemas']['CaseOut']
export type CaseStatus = CaseOut['operational_status']
export type CaseActionIn = components['schemas']['CaseActionIn']
export type OnDuty = components['schemas']['OnDutyOut']
export type CaseDetail = components['schemas']['CaseDetailOut']
export type CaseUpdateIn = components['schemas']['CaseUpdateIn']
export type WorkLogIn = components['schemas']['WorkLogIn']

// Tahap 1 refreshes screens by polling 5–10 s (TECHNICAL.md §10).
const POLL_MS = 10_000

export type CaseGroup = 'EDITABLE' | 'PENDING' | 'LOCKED'
export type CaseCounts = { all: number; editable: number; pending: number; locked: number }

export const keys = {
  cases: (status: CaseStatus | '', q: string, group?: CaseGroup) => ['cases', status, q, group ?? ''] as const,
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
export function useCases(status: CaseStatus | '', q: string, group?: CaseGroup) {
  const query = useInfiniteQuery({
    queryKey: keys.cases(status, q, group),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrapPage(
        api.GET('/v1/cases', {
          params: { query: { status: status ? [status] : undefined, q: q || undefined, group, limit: PAGE_SIZE, cursor: pageParam } },
        }),
      ),
    getNextPageParam: (last) => last.next,
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  })
  const rows = useMemo(() => dedupe(query.data?.pages.flatMap((p) => p.rows) ?? []), [query.data])
  const first = query.data?.pages[0]
  // Chip badges and list total from the first page's meta: same request, same snapshot as the rows.
  return { ...query, rows, total: first?.total, counts: first?.counts as CaseCounts | undefined }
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

export function useVessels() {
  return useQuery({
    queryKey: ['vessels'],
    queryFn: () => unwrap(api.GET('/v1/vessels', { params: { query: { status: 'active' } } })),
    staleTime: 5 * 60_000,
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


export function useCaseAction() {
  const invalidate = useInvalidateCase()
  return useMutation({
    mutationFn: ({ caseId, body }: { caseId: string; body: CaseActionIn }) =>
      unwrap(api.POST('/v1/cases/{case_id}/actions', { params: { path: { case_id: caseId } }, body })),
    onSettled: invalidate,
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

// ---------------------------------------------------------------- web flow (HANDOFF §5, §7)

/** Detail, timeline, work log and audit of one case: every key starts ['cases', <kind>, id]. */
function useInvalidateCase() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['cases'] })
}

export function useCreateDraft() {
  const invalidate = useInvalidateCase()
  return useMutation({
    // Alarm Center (that also holds the Site Medic role) may pick the vessel; Site Medic sends none.
    mutationFn: (vesselId?: string) => unwrap(api.POST('/v1/cases/drafts', { body: vesselId ? { vessel_id: vesselId } : undefined })),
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
