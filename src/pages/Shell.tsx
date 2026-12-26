import { Suspense, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ShieldCheck, Github, Sun, Moon } from 'lucide-react'
import { useTheme } from '../components/Theme'
import { tools, categories } from '../tools/registry'
import { Wordmark } from '../components/Logo'

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col bg-canvas">
      <Header />
      <main className="flex-1 px-4 pb-16 pt-24 sm:px-6 sm:pt-28 lg:px-8 safe-area-pb">{children}</main>
      <Footer />
<SafeArea />
    </div>
  )
}

function ThemeToggle() {
  const { theme, toggle } = useTheme()
  return (
    <button
      onClick={toggle}
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      className="flex h-11 w-11 items-center justify-center rounded-pill text-ink transition hover:bg-bone"
    >
      {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  )
}

/* Floating white pill nav, docked below the viewport top (DESIGN.md §4). */
function Header() {
  return (
    <header className="sticky top-4 z-20 px-4 sm:top-6 sm:px-6 lg:px-8 safe-area-pt">
      <div className="mx-auto flex max-w-5xl items-center justify-between rounded-pill border border-taupe/60 bg-lifted py-2 pl-5 pr-2 shadow-[0_4px_24px_rgba(0,0,0,0.04)]">
        <Wordmark />
        <div className="flex items-center gap-1 sm:gap-3">
          <ThemeToggle />
          <span className="hidden items-center gap-1.5 text-sm font-medium text-slate sm:flex">
            <ShieldCheck className="h-4 w-4 text-signal" aria-hidden="true" /> Files stay local
          </span>
          <a
            className="flex h-11 items-center gap-1.5 rounded-pill px-4 text-sm font-medium text-ink transition hover:bg-bone"
            href="https://github.com/Z3PHYRZZ/DoPDF"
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
function SafeArea() {
  return (
    <style>{`
      .safe-area-pt {
        padding-top: max(0.5rem, env(safe-area-inset-top));
      }
      .safe-area-pb {
        padding-bottom: max(1rem, env(safe-area-inset-bottom));
      }
    `}</style>
  )
}

function Footer() {
  return (
    <footer className="bg-[#141413] px-4 pb-10 pt-14 text-[#f3f0ee] sm:px-6 lg:px-8 dark:bg-[#111110] safe-area-pb">
      <div className="mx-auto max-w-6xl w-full">
        <h2 className="max-w-3xl text-3xl font-medium tracking-[-0.02em] sm:text-4xl">
          Every PDF tool. Not one file leaves your browser.
        </h2>
        <div className="mt-10 grid grid-cols-2 gap-8 sm:grid-cols-3 lg:grid-cols-5">
          {categories.map((c) => (
            <div key={c}>
              <p className="mb-3 text-xs font-bold uppercase tracking-[0.04em] text-[#d1cdc7]">{c}</p>
              <ul className="space-y-1.5 text-sm">
                {tools
                  .filter((t) => t.category === c)
                  .map((t) => (
                    <li key={t.id}>
                      <Link className="text-[#c9c6c3] transition hover:text-[#f3f0ee]" to={`/tool/${t.id}`}>
                        {t.name}
                      </Link>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-12 flex flex-col gap-3 border-t border-white/15 pt-6 text-sm text-[#9b9997] sm:flex-row sm:items-center sm:justify-between">
          <p>DoPDF, free PDF tools that never upload your files.</p>
          <a className="underline transition hover:text-[#f3f0ee]" href="https://github.com/Z3PHYRZZ">
            Built by Z3PHYRZZ
          </a>
        </div>
      </div>
    </footer>
  )
}

export { Suspense }
