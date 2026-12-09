/** Line icons for the sidebar (24x24, stroke). Decorative: the menu label is the accessible name. */
const PATHS = {
  // Lucide-style line icons (24x24, stroke 2), one per menu in HANDOFF §6.8.
  stethoscope: 'M5 3v6a5 5 0 0010 0V3M5 3H3M15 3h2M10 14v2a5 5 0 0010 0v-2M20 14a2 2 0 100-4 2 2 0 000 4z',
  siren: 'M7 18v-6a5 5 0 0110 0v6M5 21h14M4 18h16v3H4zM12 2v2M4.2 5.2l1.4 1.4M19.8 5.2l-1.4 1.4',
  phone: 'M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.4 1.8.7 2.7a2 2 0 01-.5 2.1L8 9.8a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.7.7a2 2 0 011.7 2z',
  pulse: 'M22 12h-4l-3 9L9 3l-3 9H2',
  queue: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  consult: 'M9 3h6l1 2h3v16H5V5h3l1-2zM9 12h6M9 16h4',
  file: 'M7 3h7l5 5v13H7V3zM14 3v5h5M10 13h6M10 17h6',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  report: 'M5 20V10M12 20V4M19 20v-7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
  alert: 'M12 3l10 18H2L12 3zM12 10v5M12 18h.01',
  users: 'M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM22 21v-2a4 4 0 00-3-3.9M16 3.1a4 4 0 010 7.8',
  monitor: 'M3 4h18v12H3zM8 20h8M12 16v4M6 10h3l2-3 2 6 2-3h3',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
} as const

export type NavIconName = keyof typeof PATHS

export function NavIcon({ name, className = 'size-5' }: { name: NavIconName; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  )
}
