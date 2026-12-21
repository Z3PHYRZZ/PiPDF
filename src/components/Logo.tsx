import { Link } from 'react-router-dom'

/* Wordmark only. No invented symbol: the pi glyph in signal orange is the
   single brand gesture (DESIGN.md §2), the name carries the rest. */
export function Wordmark() {
  return (
    <Link to="/" className="flex items-baseline gap-0.5" aria-label="PiPDF home">
      <span className="text-xl font-medium tracking-[-0.02em] text-ink">Pi</span>
      <span className="text-xl font-medium tracking-[-0.02em] text-signal">PDF</span>
    </Link>
  )
}
