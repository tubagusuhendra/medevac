import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, unwrap, unwrapPage } from '../../api/client'
import type { components } from '../../api/schema'

export type IntakeIn = components['schemas']['IntakeIn']
export type IntakeOut = components['schemas']['IntakeOut']
export type IntakeUpdateIn = components['schemas']['IntakeUpdateIn']
export type Condition = NonNullable<IntakeIn['condition']>
export type IncidentType = IntakeIn['incident_types'] extends (infer T)[] | undefined ? T : never

const MINE = ['intake-reports', 'mine'] as const
const PAGE_SIZE = 20

/**
 * Send one Lapor Cepat. The Idempotency-Key is chosen by the screen and kept across retries, so a
 * resend after a lost response returns the stored report instead of creating a second one.
 */
export function useSendQuickReport() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ body, key }: { body: IntakeIn; key: string }) =>
      unwrap(api.POST('/v1/intake-reports', { body, params: { header: { 'Idempotency-Key': key } } })),
    onSettled: () => qc.invalidateQueries({ queryKey: MINE }),
  })
}

/** "Laporan saya", 20 per page (same pattern as the case queue: cursor paging, "Muat lebih banyak"). */
export function useMyReports() {
  const query = useInfiniteQuery({
    queryKey: MINE,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      unwrapPage(api.GET('/v1/intake-reports/mine', { params: { query: { limit: PAGE_SIZE, cursor: pageParam } } })),
    getNextPageParam: (last) => last.next,
    refetchInterval: 10_000, // shows when Alarm Center opens a case from it
  })
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.rows) ?? [], [query.data])
  return { ...query, rows }
}

export function useReport(id: string | undefined) {
  return useQuery({
    queryKey: ['intake-reports', 'detail', id],
    queryFn: () => unwrap(api.GET('/v1/intake-reports/{intake_id}', { params: { path: { intake_id: id! } } })),
    enabled: !!id,
  })
}

export function useUpdateReport(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: IntakeUpdateIn) =>
      unwrap(api.PUT('/v1/intake-reports/{intake_id}', { params: { path: { intake_id: id } }, body })),
    onSettled: () => qc.invalidateQueries({ queryKey: ['intake-reports'] }),
  })
}

export function useCancelReport() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      unwrap(api.POST('/v1/intake-reports/{intake_id}/cancel', { params: { path: { intake_id: id } }, body: { reason } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ['intake-reports'] }),
  })
}

/** Where the report is now; only "Menunggu Alarm Center" can still be changed or cancelled. */
export const reportState = (r: IntakeOut) =>
  r.cancelled_at ? 'Dibatalkan' : r.case_id ? 'Kasus sudah dibuka' : 'Menunggu Alarm Center'
