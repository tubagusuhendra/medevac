/** MEDSA mark: white cross on a rounded square. `tile` = square color. */
export function Logo({ tile = 'var(--color-ink)', className = 'size-10' }: { tile?: string; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={`shrink-0 ${className}`}>
      <rect width="32" height="32" rx="7" fill={tile} />
      <path fill="white" d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" />
    </svg>
  )
}
