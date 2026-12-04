import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ApiError } from './api/client'
import { Toaster } from './components/Toaster'
import { AuthProvider, useAuth } from './features/auth/AuthProvider'
import { ContextPage } from './features/auth/ContextPage'
import { LoginPage } from './features/auth/LoginPage'
import { CaseDetailPage } from './features/cases/CaseDetailPage'
import { QueuePage } from './features/cases/QueuePage'
import { QuickReportPage } from './features/quick-report/QuickReportPage'
import { MyCasesPage } from './features/doctor/MyCasesPage'
import { MasterPage } from './features/master/MasterPage'
import { SiteMedicPage } from './features/site-medic/SiteMedicPage'
import { AlarmCenterPage } from './features/alarm-center/AlarmCenterPage'
import { AppShell } from './layouts/AppShell'

// Retry once for network/5xx blips; a 4xx (forbidden, not found, invalid) will not change on retry.
const retry = (count: number, e: unknown) => count < 1 && !(e instanceof ApiError && e.status < 500)
const newQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry } } })

/**
 * stage: 'session' = logged in (context may be empty); 'context' = role + vessel chosen.
 * `roles` limits a screen to those roles; anyone else is sent home. UI only: the API checks again.
 */
function Guard({ stage, roles, children }: { stage: 'session' | 'context'; roles?: string[]; children: ReactNode }) {
  const { status, session } = useAuth()
  if (status === 'loading') {
    return (
      <p role="status" className="p-10 text-sm text-muted">
        Memuat sesi…
      </p>
    )
  }
  if (status === 'anonymous') return <Navigate to="/login" replace />
  if (stage === 'context' && !session?.context) return <Navigate to="/select-context" replace />
  if (roles && !roles.includes(session?.context?.role_code ?? '')) return <Navigate to="/" replace />
  return children
}

function Home() {
  const { session } = useAuth()
  if (session?.context?.role_code === 'ALARM_CENTER') return <Navigate to="/alarm-center" replace />
  if (session?.context?.role_code === 'DOCTOR') return <MyCasesPage />
  // Site Medic's home is the field intake workspace (HANDOFF §6.2); Lapor Cepat stays in the menu.
  if (session?.context?.role_code === 'SITE_MEDIC') return <Navigate to="/site-medic" replace />
  return (
    <section className="rounded-lg border border-line-soft bg-white p-6">
      <h1 className="text-lg font-semibold">Halo, {session?.user.full_name}</h1>
      <p className="mt-1 text-sm text-muted">Layar untuk peran ini dibangun di tiket berikutnya.</p>
    </section>
  )
}

export default function App() {
  // One cache per mounted app (tests mount many; a module-level client would leak between them).
  const [queryClient] = useState(newQueryClient)
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Toaster />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/select-context"
              element={
                <Guard stage="session">
                  <ContextPage />
                </Guard>
              }
            />
            <Route path="/quick-report" element={<Navigate to="/quick-reports" replace />} />
            <Route
              path="/quick-reports"
              element={
                <Guard stage="context" roles={['SITE_MEDIC']}>
                  <QuickReportPage />
                </Guard>
              }
            />
            <Route
              element={
                <Guard stage="context">
                  <AppShell />
                </Guard>
              }
            >
              <Route index element={<Home />} />
              <Route path="cases/:id" element={<CaseDetailPage />} />
              <Route
                path="alarm-center"
                element={
                  <Guard stage="context" roles={['ALARM_CENTER']}>
                    <AlarmCenterPage />
                  </Guard>
                }
              />
              {/* Incoming phone/radio calls and unlinked reports (pre-web flow screen, kept for intake). */}
              <Route
                path="intake"
                element={
                  <Guard stage="context" roles={['ALARM_CENTER']}>
                    <QueuePage />
                  </Guard>
                }
              />
              <Route
                path="site-medic"
                element={
                  <Guard stage="context" roles={['SITE_MEDIC']}>
                    <SiteMedicPage />
                  </Guard>
                }
              />
              <Route path="master" element={<Navigate to="/master/vessels" replace />} />
              <Route path="master/:slug" element={<MasterPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
