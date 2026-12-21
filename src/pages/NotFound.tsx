import { Link } from 'react-router-dom'

export function NotFound() {
  return (
    <div className="mx-auto max-w-xl space-y-4 text-center">
      <h1 className="text-3xl font-medium tracking-[-0.02em]">Page not found</h1>
      <p className="text-slate">That URL doesn't match a tool.</p>
      <Link className="text-link underline hover:text-ink" to="/">
        Back to all tools
      </Link>
    </div>
  )
}
