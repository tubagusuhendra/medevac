import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './features/auth/AuthProvider'
import { ContextPage } from './features/auth/ContextPage'
import { LoginPage } from './features/auth/LoginPage'
import { DesktopLayout } from './layouts/DesktopLayout'

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } })

/** stage: 'session' = logged in (context may be empty); 'context' = role + vessel chosen. */
function Guard({ stage, children }: { stage: 'session' | 'context'; children: ReactNode }) {
  const { status, session } = useAuth()
  if (status === 'loading') {
    return (
      <p role="status" className="p-10 text-sm text-muted">
        Memuat sesi…
      </p>
    )
  }
  if (status === 'anonymous') return <Navigate to="/masuk" replace />
  if (stage === 'context' && !session?.context) return <Navigate to="/pilih-konteks" replace />
  return children
}

function Home() {
  const { session } = useAuth()
  return (
    <section className="rounded-lg border border-line-soft bg-white p-6">
      <h1 className="text-lg font-semibold">Halo, {session?.user.full_name}</h1>
      <p className="mt-1 text-sm text-muted">Layar untuk peran ini dibangun di tiket berikutnya.</p>
    </section>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/masuk" element={<LoginPage />} />
            <Route
              path="/pilih-konteks"
              element={
                <Guard stage="session">
                  <ContextPage />
                </Guard>
              }
            />
            <Route
              element={
                <Guard stage="context">
                  <DesktopLayout />
                </Guard>
              }
            >
              <Route index element={<Home />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
