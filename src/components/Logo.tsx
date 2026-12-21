import { Link } from 'react-router-dom'

/* The two-circle mark: the only place brand red/yellow appear (DESIGN.md §2). */
export function Logo({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size * 0.62}
      viewBox="0 0 100 62"
      role="img"
      aria-label="PiPDF logo"
    >
      <circle cx="31" cy="31" r="31" fill="var(--color-mc-red)" />
      <circle cx="69" cy="31" r="31" fill="var(--color-mc-yellow)" opacity="0.9" />
      <text
        x="50"
        y="39"
        textAnchor="middle"
        fontSize="26"
        fontWeight="600"
        fill="var(--color-ink)"
        fontFamily="inherit"
      >
        π
      </text>
    </svg>
  )
}

export function Wordmark({ size = 34 }: { size?: number }) {
  return (
    <Link to="/" className="flex items-center gap-2.5" aria-label="PiPDF home">
      <Logo size={size} />
      <span className="text-xl font-medium tracking-[-0.02em] text-ink">PiPDF</span>
    </Link>
  )
}
