import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ErrorNotice } from '../../components/ErrorNotice'
import { AuthShell } from './AuthShell'
import { useAuth } from './AuthProvider'
import { roleLabel } from './labels'

/** FR-01: pick one role + vessel scope. The backend re-checks it on every request. */
export function ContextPage() {
  const { session, selectContext, logout } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const contexts = session?.contexts ?? []

  async function choose(scopeId: string) {
    setBusy(scopeId)
    setError(null)
    try {
      await selectContext(scopeId)
      navigate('/', { replace: true })
    } catch (e) {
      setError(e)
      setBusy(null)
    }
  }

  return (
    <AuthShell>
      <h1 className="text-2xl font-semibold">Pilih peran untuk sesi ini</h1>
      <p className="mt-1.5 text-sm text-muted">
        {session?.user.full_name}, akun Anda punya {contexts.length} peran. Menu dan data yang
        tampil mengikuti pilihan ini.
      </p>

      <ul className="mt-8 space-y-2.5">
        {contexts.map((c) => (
          <li key={c.scope_id}>
            <button
              type="button"
              onClick={() => choose(c.scope_id)}
              disabled={busy !== null}
              className="group flex w-full items-center justify-between gap-4 rounded-md border border-line bg-white px-4 py-3.5 text-left hover:border-action disabled:opacity-60"
            >
              <span>
                <span className="block font-semibold">{roleLabel(c.role_code)}</span>
                <span className="block text-sm text-muted">
                  {c.vessel_name ?? 'Semua kapal'}
                </span>
              </span>
              <span className="text-sm font-medium text-action">
                {busy === c.scope_id ? 'Membuka…' : 'Pilih'}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-4">
        <ErrorNotice error={error} />
      </div>

      <button
        type="button"
        onClick={() => logout().then(() => navigate('/login', { replace: true }))}
        className="mt-6 text-sm text-muted underline underline-offset-2 hover:text-ink"
      >
        Bukan akun Anda? Keluar
      </button>
    </AuthShell>
  )
}
