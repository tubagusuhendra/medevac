import { ApiError } from '../api/client'

/** Error message plus request_id so support can trace it (CLAUDE.md: show request_id on errors). */
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null
  const api = error instanceof ApiError ? error : null
  return (
    <div role="alert" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5 text-sm">
      <p className="font-medium text-danger">{api?.message ?? 'Tidak dapat terhubung ke server.'}</p>
      {api && <p className="mt-1 text-xs text-muted">ID permintaan: {api.requestId}</p>}
    </div>
  )
}
