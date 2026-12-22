import { Link } from 'react-router-dom'

/* The mark: signal-orange square with the cream pi glyph (DESIGN.md §2).
   Used in the header next to the wordmark and as the favicon. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-[8px] bg-signal"
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 64 64" width={size * 0.72} height={size * 0.72}>
        <text
          x="32"
          y="45"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontSize="38"
          fontWeight="700"
          fill="#f3f0ee"
          textAnchor="middle"
        >
          π
        </text>
      </svg>
    </span>
  )
}

/* Wordmark + mark. The pi glyph in signal orange is the single brand
   gesture; the name carries the rest. */
export function Wordmark() {
  return (
    <Link to="/" className="flex items-center gap-2" aria-label="PiPDF home">
      <LogoMark size={28} />
      <span className="flex items-baseline gap-0.5">
        <span className="text-xl font-medium tracking-[-0.02em] text-ink">Pi</span>
        <span className="text-xl font-medium tracking-[-0.02em] text-signal">PDF</span>
      </span>
    </Link>
  )
}
