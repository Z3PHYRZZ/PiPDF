import { Link } from 'react-router-dom'

export function NotFound() {
  return (
    <div className="mx-auto max-w-xl space-y-4 text-center">
      <h1 className="text-3xl font-bold">Page not found</h1>
      <p className="text-ink-400">That URL doesn't match a tool.</p>
      <Link className="text-accent hover:underline" to="/">
        Back to all tools
      </Link>
    </div>
  )
}
