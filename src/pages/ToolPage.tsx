import { Component, lazy, Suspense, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { getTool, type ToolMeta } from '../tools/registry'

// One lazy component per tool, cached at module level (H9). Calling lazy()
// in the render body created a new component type on every re-render, which
// remounted the tool and wiped the user's files/options/results whenever an
// ancestor re-rendered (e.g. toggling the theme mid-conversion).
const lazyCache = new Map<string, LazyExoticComponent<ComponentType>>()

export function lazyToolComponent(tool: ToolMeta): LazyExoticComponent<ComponentType> {
  let cmp = lazyCache.get(tool.id)
  if (!cmp) {
    cmp = lazy(tool.component)
    lazyCache.set(tool.id, cmp)
  }
  return cmp
}

function isChunkLoadError(error: Error): boolean {
  return /failed to fetch dynamically imported module|importing a module script failed|chunkloaderror|loading chunk/i.test(
    `${error.name} ${error.message}`,
  )
}

/** A render throw or a stale-chunk 404 must not white-screen the app (H9). */
export class ToolErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const chunk = isChunkLoadError(error)
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-stadium bg-lifted p-6 text-center" role="alert">
        <h2 className="text-xl font-medium">
          {chunk ? 'This tool could not load' : 'This tool ran into a problem'}
        </h2>
        <p className="text-sm text-slate">
          {chunk
            ? 'The app was probably updated while this tab was open, so the tool file it asked for no longer exists. Reloading fixes it; your files never left this device.'
            : 'Something in this tool crashed. Reloading the page should recover it; your files never left this device.'}
        </p>
        <button
          className="rounded-cta bg-ink px-5 py-2.5 text-sm font-medium text-canvas hover:bg-charcoal"
          onClick={() => window.location.reload()}
        >
          Reload page
        </button>
      </div>
    )
  }
}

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
  const Cmp = lazyToolComponent(tool)
  return (
    <div className="space-y-6">
      <Link
        to="/"
        className="inline-flex items-center gap-1.5 text-sm text-slate transition hover:text-ink"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All tools
      </Link>
      <ToolErrorBoundary key={tool.id}>
        <Suspense
          fallback={
            <div className="flex h-64 items-center justify-center text-slate">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-signal border-t-transparent" aria-hidden="true" />
            </div>
          }
        >
          <Cmp />
        </Suspense>
      </ToolErrorBoundary>
    </div>
  )
}
