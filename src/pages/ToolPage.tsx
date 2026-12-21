import { lazy, Suspense } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { getTool } from '../tools/registry'

export function ToolPage() {
  const { id } = useParams()
  const tool = id ? getTool(id) : undefined
  if (!tool) {
    return (
      <div className="mx-auto max-w-xl space-y-4 text-center">
        <h1 className="text-3xl font-medium tracking-[-0.02em]">Tool not found</h1>
        <Link className="text-link underline hover:text-ink" to="/">
          Back to all tools
        </Link>
      </div>
    )
  }
  const Cmp = lazy(tool.component)
  return (
    <div className="space-y-6">
      <Link
        to="/"
        className="inline-flex items-center gap-1.5 text-sm text-slate transition hover:text-ink"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All tools
      </Link>
      <Suspense
        fallback={
          <div className="flex h-64 items-center justify-center text-slate">
            <span className="h-6 w-6 animate-spin rounded-full border-2 border-signal border-t-transparent" aria-hidden="true" />
          </div>
        }
      >
        <Cmp />
      </Suspense>
    </div>
  )
}
