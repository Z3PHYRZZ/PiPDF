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
        <h1 className="text-2xl font-bold">Tool not found</h1>
        <Link className="text-accent hover:underline" to="/">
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
        className="inline-flex items-center gap-1.5 text-sm text-ink-400 transition hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" /> All tools
      </Link>
      <Suspense
        fallback={
          <div className="flex h-64 items-center justify-center text-ink-400">
            <span className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          </div>
        }
      >
        <Cmp />
      </Suspense>
    </div>
  )
}
