import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  XHR_HEADERS,
  api,
  refreshSession,
  setAccessToken,
  setOnSessionLost,
  unwrap,
  type SessionOut,
} from '../../api/client'

type Status = 'loading' | 'anonymous' | 'authenticated'

type AuthValue = {
  status: Status
  session: SessionOut | null
  login: (username: string, password: string) => Promise<SessionOut>
  selectContext: (scopeId: string) => Promise<SessionOut>
  changePassword: (oldPassword: string, newPassword: string) => Promise<SessionOut>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

/** Session state stays in React memory only; nothing is written to localStorage/sessionStorage. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [session, setSession] = useState<SessionOut | null>(null)

  const apply = useCallback((s: SessionOut | null) => {
    setAccessToken(s?.access_token ?? null)
    setSession(s)
    setStatus(s ? 'authenticated' : 'anonymous')
  }, [])

  useEffect(() => {
    setOnSessionLost(() => apply(null))
    // Silent refresh on start: the httpOnly cookie survives reloads, the access token does not.
    void refreshSession().then(apply)
  }, [apply])

  const value = useMemo<AuthValue>(
    () => ({
      status,
      session,
      async login(username, password) {
        const s = await unwrap(api.POST('/v1/auth/login', { body: { username, password } }))
        apply(s)
        return s
      },
      async selectContext(scopeId) {
        const s = await unwrap(api.POST('/v1/auth/context', { body: { scope_id: scopeId } }))
        apply(s)
        return s
      },
      async changePassword(oldPassword, newPassword) {
        const s = await unwrap(api.POST('/v1/auth/password', { body: { old_password: oldPassword, new_password: newPassword } }))
        apply(s)
        return s
      },
      async logout() {
        await api.POST('/v1/auth/logout', { headers: XHR_HEADERS }).catch(() => undefined)
        apply(null)
      },
    }),
    [status, session, apply],
  )

  return <AuthContext value={value}>{children}</AuthContext>
}

// oxlint-disable-next-line react/only-export-components -- hook belongs with its provider
export function useAuth(): AuthValue {
  const v = use(AuthContext)
  if (!v) throw new Error('useAuth must be used inside AuthProvider')
  return v
}
