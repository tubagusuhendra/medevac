import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ApiError } from './api/client'
import { ConfirmDialog } from './components/ConfirmDialog'
import { Toaster } from './components/Toaster'
import { AuthProvider, useAuth } from './features/auth/AuthProvider'
import { ChangePasswordPage } from './features/auth/ChangePasswordPage'
import { ContextPage } from './features/auth/ContextPage'
import { LoginPage } from './features/auth/LoginPage'
import { DoctorPage } from './features/doctor/DoctorPage'
import { MasterPage } from './features/master/MasterPage'
import { ReportsPage } from './features/reports/ReportsPage'
import { SiteMedicPage } from './features/site-medic/SiteMedicPage'
import { AlarmCenterPage } from './features/alarm-center/AlarmCenterPage'
import { AdminPage } from './features/admin/AdminPage'
import { GatewayPage } from './features/gateway/GatewayPage'
import { UsersPage } from './features/users/UsersPage'
import { MonitorPage } from './features/monitor/MonitorPage'
import { ROLE_HOME, RolesPage } from './features/roles/RolesPage'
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
  // IMP-12a: an imported account changes its default password before anything else (API returns 403 too).
  if (session?.user.must_change_password) return <Navigate to="/change-password" replace />
  if (stage === 'context' && !session?.context) return <Navigate to="/select-context" replace />
  if (roles && !roles.includes(session?.context?.role_code ?? '')) return <Navigate to="/" replace />
  return children
}

/** Change-password screen: any signed-in user (it is also where a forced change lands). */
function PasswordGuard() {
  const { status } = useAuth()
  if (status === 'loading') return null
  if (status === 'anonymous') return <Navigate to="/login" replace />
  return <ChangePasswordPage />
}

/** Each role lands on its workspace; roles without one (PJ Klinik) land on Roles (HANDOFF §6.1). */
function Home() {
  const { session } = useAuth()
  return <Navigate to={ROLE_HOME[session?.context?.role_code ?? ''] ?? '/roles'} replace />
}

export default function App() {
  // One cache per mounted app (tests mount many; a module-level client would leak between them).
  const [queryClient] = useState(newQueryClient)
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Toaster />
          <ConfirmDialog />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/change-password" element={<PasswordGuard />} />
            <Route
              path="/select-context"
              element={
                <Guard stage="session">
                  <ContextPage />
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
              <Route
                path="alarm-center"
                element={
                  <Guard stage="context" roles={['ALARM_CENTER']}>
                    <AlarmCenterPage />
                  </Guard>
                }
              />
              <Route
                path="doctor"
                element={
                  <Guard stage="context" roles={['DOCTOR']}>
                    <DoctorPage />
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
              <Route
                path="reports"
                element={
                  <Guard stage="context" roles={['ALARM_CENTER', 'VIEWER']}>
                    <ReportsPage />
                  </Guard>
                }
              />
              <Route path="roles" element={<RolesPage />} />
              <Route path="monitor" element={<MonitorPage />} />
              <Route
                path="admin"
                element={
                  <Guard stage="context" roles={['ADMIN']}>
                    <AdminPage />
                  </Guard>
                }
              />
              <Route
                path="users"
                element={
                  <Guard stage="context" roles={['ADMIN']}>
                    <UsersPage />
                  </Guard>
                }
              />
              <Route
                path="gateway/:tab?"
                element={
                  <Guard stage="context" roles={['ADMIN']}>
                    <GatewayPage />
                  </Guard>
                }
              />
              <Route path="master/users" element={<Navigate to="/users" replace />} />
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
