/** Medical-responsibility notice, shown on every screen (app shell, login, role selection). */
export const DISCLAIMER =
  'Sistem ini merupakan platform pendukung koordinasi layanan medis darurat dan dokumentasi klinis. Seluruh keputusan medis tetap menjadi tanggung jawab tenaga medis yang berwenang.'

/**
 * Last element of the page (the shell is `min-h-dvh` flex column with `main flex-1`), not sticky: a
 * sticky footer covered sticky action bars such as Site Medic save. `contentinfo` landmark for screen readers.
 */
export function DisclaimerFooter() {
  return (
    <footer className="border-t border-line-soft bg-white px-4 py-2 text-center text-[11px] leading-snug text-label md:px-5">
      {DISCLAIMER}
    </footer>
  )
}
