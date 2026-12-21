import { Suspense, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ShieldCheck, Github } from 'lucide-react'
import * as Lucide from 'lucide-react'
import { tools, categories } from '../tools/registry'
import { Wordmark } from '../components/Logo'

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col bg-canvas">
      <Header />
      <main className="flex-1 px-4 pb-16 pt-24 sm:px-6 sm:pt-28 lg:px-8">{children}</main>
      <Footer />
    </div>
  )
}

/* Floating white pill nav, docked below the viewport top (DESIGN.md §4). */
function Header() {
  return (
    <header className="sticky top-4 z-20 px-4 sm:top-6 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-5xl items-center justify-between rounded-pill border border-taupe/60 bg-white py-2 pl-5 pr-2 shadow-[0_4px_24px_rgba(0,0,0,0.04)]">
        <Wordmark />
        <div className="flex items-center gap-1 sm:gap-3">
          <span className="hidden items-center gap-1.5 text-sm font-medium text-slate sm:flex">
            <ShieldCheck className="h-4 w-4 text-signal" aria-hidden="true" /> Files stay local
          </span>
          <a
            className="flex h-11 items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-ink transition hover:bg-bone"
            href="https://github.com/Z3PHYRZZ/PiPDF"
            target="_blank"
            rel="noreferrer"
          >
            <Github className="h-4 w-4" aria-hidden="true" /> GitHub
          </a>
        </div>
      </div>
    </header>
  )
}

/* Ink footer with conversational headline (DESIGN.md §4); links grouped by
   the real categories the app has, nothing more. */
function Footer() {
  return (
    <footer className="bg-ink px-4 pb-10 pt-14 text-canvas sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
        <h2 className="max-w-3xl text-3xl font-medium tracking-[-0.02em] sm:text-4xl">
          Every PDF tool. Not one file leaves your browser.
        </h2>
        <div className="mt-10 grid grid-cols-2 gap-8 sm:grid-cols-3 lg:grid-cols-5">
          {categories.map((c) => (
            <div key={c}>
              <p className="mb-3 text-xs font-bold uppercase tracking-[0.04em] text-taupe">{c}</p>
              <ul className="space-y-1.5 text-sm">
                {tools
                  .filter((t) => t.category === c)
                  .map((t) => (
                    <li key={t.id}>
                      <Link className="text-canvas/80 transition hover:text-canvas" to={`/tool/${t.id}`}>
                        {t.name}
                      </Link>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-12 flex flex-col gap-3 border-t border-white/30 pt-6 text-sm text-canvas/60 sm:flex-row sm:items-center sm:justify-between">
          <p>PiPDF, free PDF tools that never upload your files.</p>
          <a className="underline transition hover:text-canvas" href="https://github.com/Z3PHYRZZ">
            Built by Z3PHYRZZ
          </a>
        </div>
      </div>
    </footer>
  )
}

export function Icon({ name, className }: { name: string; className?: string }) {
  const key = name
    .split('-')
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join('')
  const Cmp = (Lucide as unknown as Record<string, Lucide.LucideIcon>)[key] ?? Lucide.File
  return <Cmp className={className} strokeWidth={1.6} aria-hidden="true" />
}

export { Suspense }
