import { Suspense, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ShieldCheck, Github } from 'lucide-react'
import * as Lucide from 'lucide-react'
import { tools, categories } from '../tools/registry'

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <Header />
      <main className="flex-1 px-4 py-8 sm:px-6 lg:px-8">{children}</main>
      <Footer />
    </div>
  )
}

function Header() {
  return (
    <header className="sticky top-0 z-20 border-b border-ink-800 bg-ink-950/80 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6 lg:px-8">
        <Link to="/" className="flex items-center gap-2 text-lg font-bold">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-white">π</span>
          PiPDF
        </Link>
        <div className="flex items-center gap-3 text-sm text-ink-400">
          <span className="hidden items-center gap-1.5 sm:flex">
            <ShieldCheck className="h-4 w-4 text-emerald-400" /> Files stay local
          </span>
          <a
            className="flex items-center gap-1.5 hover:text-white"
            href="https://github.com/Z3PHYRZZ/PiPDF"
            target="_blank"
            rel="noreferrer"
          >
            <Github className="h-4 w-4" /> GitHub
          </a>
        </div>
      </div>
    </header>
  )
}

function Footer() {
  return (
    <footer className="border-t border-ink-800 px-4 py-6 text-sm text-ink-400 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
          {categories.map((c) => (
            <div key={c}>
              <p className="mb-1 font-semibold text-ink-300">{c}</p>
              <ul className="space-y-0.5 text-xs">
                {tools
                  .filter((t) => t.category === c)
                  .map((t) => (
                    <li key={t.id}>
                      <Link className="hover:text-white" to={`/tool/${t.id}`}>
                        {t.name}
                      </Link>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="border-t border-ink-800 pt-4 text-xs">
          PiPDF — free PDF tools that never upload your files. Built by{' '}
          <a className="text-accent hover:underline" href="https://github.com/Z3PHYRZZ">
            Z3PHYRZZ
          </a>
          .
        </p>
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
  return <Cmp className={className} strokeWidth={1.6} />
}

export { Suspense }
