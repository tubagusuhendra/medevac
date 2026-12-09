import { DisclaimerFooter } from '../../components/DisclaimerFooter'
import { Logo } from '../../components/Logo'
import type { ReactNode } from 'react'

/** Split frame for login + context screens: navy identity band (mockup header color), form right. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh flex-col">
      {/* Window-high frame: footer is the frozen last row; the row above scrolls. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row">
        <aside className="bg-ink text-white md:flex md:w-[38%] md:max-w-md md:flex-col md:justify-between">
          <div className="flex items-center gap-3 px-6 py-4 md:px-10 md:pt-12">
            <Logo className="size-9" tile="var(--color-ink-2)" />
            <div className="leading-tight">
              <div className="text-base font-semibold">MEDSA</div>
              <div className="text-sm text-on-ink-muted">Kapal Pertamina</div>
            </div>
          </div>
          <p className="hidden px-10 pb-12 text-base leading-relaxed text-on-ink-muted md:block">
            Koordinasi kasus medis darurat dari kapal. Setiap sesi berjalan dalam satu peran dan satu
            cakupan kapal; semua aksi tercatat atas nama Anda.
          </p>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="flex flex-1 items-start justify-center px-6 py-10 md:items-center md:px-12">
            <div className="w-full max-w-sm">{children}</div>
          </main>
        </div>
      </div>
      <DisclaimerFooter />
    </div>
  )
}
