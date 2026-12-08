/** Medical-responsibility notice, shown on every screen (app shell, login, role selection). */
export const DISCLAIMER =
  'Sistem ini merupakan platform pendukung koordinasi layanan medis darurat dan dokumentasi klinis. Seluruh keputusan medis tetap menjadi tanggung jawab tenaga medis yang berwenang.'

/**
 * Pinned to the bottom edge of the window and kept in the page flow, so it never covers content. The
 * Toaster sits above it (z-50). `contentinfo` landmark for screen readers.
 */
export function DisclaimerFooter() {
  return (
    <footer className="sticky bottom-0 z-10 border-t border-line-soft bg-white px-4 py-2 text-center text-[11px] leading-snug text-label md:px-5">
      {DISCLAIMER}
    </footer>
  )
}
