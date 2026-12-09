/** Medical-responsibility notice, shown on every screen (app shell, login, role selection). */
export const DISCLAIMER =
  'Sistem ini merupakan platform pendukung koordinasi layanan medis darurat dan dokumentasi klinis. Seluruh keputusan medis tetap menjadi tanggung jawab tenaga medis yang berwenang.'

/**
 * Frozen last row of the window-high shell (`h-dvh`), under sidebar and content. Not `sticky`/`fixed`:
 * the content column scrolls above it, so sticky action bars (Site Medic save) stay visible. `contentinfo`.
 */
export function DisclaimerFooter() {
  return (
    <footer className="shrink-0 border-t border-line-soft bg-white px-4 py-2 text-center text-[11px] leading-snug text-label md:px-5">
      {DISCLAIMER}
    </footer>
  )
}
