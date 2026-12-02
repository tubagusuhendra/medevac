import { useMutation } from '@tanstack/react-query'
import { api, unwrap } from '../../api/client'
import type { components } from '../../api/schema'

export type IntakeIn = components['schemas']['IntakeIn']
export type Condition = NonNullable<IntakeIn['condition']>
export type IncidentType = IntakeIn['incident_types'] extends (infer T)[] | undefined ? T : never

/**
 * Send one Lapor Cepat. The Idempotency-Key is chosen by the screen and kept across retries, so a
 * resend after a lost response returns the stored report instead of creating a second one.
 */
export function useSendQuickReport() {
  return useMutation({
    mutationFn: ({ body, key }: { body: IntakeIn; key: string }) =>
      unwrap(api.POST('/v1/intake-reports', { body, params: { header: { 'Idempotency-Key': key } } })),
  })
}
