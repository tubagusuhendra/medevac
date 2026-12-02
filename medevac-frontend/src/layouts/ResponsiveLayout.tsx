import type { ReactNode } from 'react'
import { useIsPhone } from '../lib/useIsPhone'
import { DesktopLayout } from './DesktopLayout'
import { MobileLayout } from './MobileLayout'

/**
 * A screen that has both designs in the mockups (e.g. LaporCepat.html is the phone view): on a phone
 * it is drawn with `MobileLayout`, on a browser it is the normal page inside `DesktopLayout`.
 * `children` is the same content in both; only the frame around it changes.
 */
export function ResponsiveLayout({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string
  subtitle?: string
  /** Primary action(s): the bottom bar on a phone, the end of the page in a browser. */
  actions?: ReactNode
  children: ReactNode
}) {
  const phone = useIsPhone()
  if (phone) {
    return (
      <MobileLayout title={title} subtitle={subtitle} actions={actions}>
        {children}
      </MobileLayout>
    )
  }
  return (
    <DesktopLayout>
      <section aria-labelledby="screen-title" className="mx-auto w-full max-w-2xl rounded-lg border border-line-soft bg-white">
        <div className="border-b border-line-soft px-6 py-4">
          <h1 id="screen-title" className="text-lg font-semibold">
            {title}
          </h1>
          {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
        </div>
        {children}
        {actions && <div className="border-t border-line-soft px-6 py-4">{actions}</div>}
      </section>
    </DesktopLayout>
  )
}
