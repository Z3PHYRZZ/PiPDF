import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Search, ShieldCheck, Zap, WifiOff, ArrowRight } from 'lucide-react'
import { tools, categories, type ToolCategory } from '../tools/registry'
import { Icon } from './Shell'
import { Dropzone } from '../components/ui'

export function Home() {
  const [filter, setFilter] = useState<'All' | ToolCategory>('All')
  const [q, setQ] = useState('')
  const navigate = useNavigate()
  const list = tools.filter((t) => {
    const catOk = filter === 'All' || t.category === filter
    const qOk = !q || (t.name + ' ' + t.description).toLowerCase().includes(q.toLowerCase())
    return catOk && qOk
  })
  return (
    <div className="mx-auto w-full max-w-6xl space-y-14">
      <section className="pt-6 text-center sm:pt-10">
        <h1 className="mx-auto max-w-3xl text-4xl font-medium leading-[1.05] tracking-[-0.02em] sm:text-6xl">
          Every PDF tool you need, <span className="text-signal">right here</span>
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-slate">
          Merge, split, compress, convert, edit and protect PDFs. Everything runs in your browser, so
          your files never get uploaded anywhere.
        </p>
        <div className="mx-auto mt-8 max-w-2xl">
          <Dropzone
            accept="application/pdf,image/*"
            multiple
            hint="Drop a PDF here to see the tools that fit it"
            onFiles={(files) => {
              const isPdf = files.every((f) => f.type === 'application/pdf' || f.name.endsWith('.pdf'))
              navigate(`/tool/${isPdf ? (files.length > 1 ? 'merge' : 'split') : 'img-to-pdf'}`)
            }}
          />
        </div>
        <div className="mx-auto mt-8 grid max-w-3xl gap-3 text-left sm:grid-cols-3">
          {[
            { icon: ShieldCheck, title: 'Private', text: 'No server, no upload, no file retention.' },
            { icon: Zap, title: 'Fast', text: 'Work happens on your own CPU. No queue, no wait.' },
            { icon: WifiOff, title: 'Free', text: 'No account, no watermark, no paywall.' },
          ].map((f) => (
            <div key={f.title} className="flex items-start gap-3 rounded-stadium bg-lifted px-5 py-4">
              <f.icon className="mt-0.5 h-5 w-5 shrink-0 text-signal" aria-hidden="true" />
              <p className="text-sm">
                <span className="block font-semibold">{f.title}</span>
                <span className="text-slate">{f.text}</span>
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
            {(['All', ...categories] as const).map((c) => (
              <button
                key={c}
                onClick={() => setFilter(c as 'All' | ToolCategory)}
                aria-pressed={filter === c}
                className={`rounded-pill px-4 min-h-[44px] flex items-center text-sm font-medium transition ${
                  filter === c ? 'bg-ink text-canvas' : 'bg-lifted text-charcoal hover:bg-bone'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
          <label className="relative block sm:w-64">
            <span className="sr-only">Search tools</span>
            <Search
              className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate"
              aria-hidden="true"
            />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search tools"
              className="w-full rounded-pill border border-taupe bg-lifted py-3 pl-11 pr-4 text-sm text-ink placeholder-slate focus:border-signal focus:outline-none"
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((t) => (
            <Link
              key={t.id}
              to={`/tool/${t.id}`}
              className="group flex items-start gap-4 rounded-stadium bg-lifted p-5 transition hover:shadow-[0_8px_48px_rgba(0,0,0,0.08)]"
            >
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-bone text-ink">
                <Icon name={t.icon} className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1 font-semibold">
                  {t.name}
                  <ArrowRight
                    className="h-3.5 w-3.5 opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-60"
                    aria-hidden="true"
                  />
                </span>
                <span className="block text-sm text-slate">{t.description}</span>
              </span>
            </Link>
          ))}
        </div>
        {!list.length && (
          <p className="rounded-stadium bg-lifted p-6 text-center text-slate">
            No tool matches "{q}". Try a different word, or pick a category.
          </p>
        )}
      </section>

      <section className="rounded-stadium bg-lifted p-8 sm:p-10">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.04em] text-slate">
          <span className="h-2 w-2 rounded-full bg-signal" aria-hidden="true" /> How it works
        </p>
        <h2 className="mt-3 text-2xl font-medium tracking-[-0.02em] sm:text-3xl">
          Three steps, no account
        </h2>
        <ol className="mt-6 grid gap-6 sm:grid-cols-3">
          {[
            ['Pick a tool', `Choose from ${tools.length} tools across organize, optimize, convert, edit and security.`],
            ['Drop your PDF', 'The file is read directly into this browser tab. It is never sent anywhere.'],
            ['Download the result', 'The PDF is rebuilt in memory and saved to your device.'],
          ].map(([title, text], i) => (
            <li key={title} className="flex gap-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ink text-sm font-semibold text-canvas">
                {i + 1}
              </span>
              <span>
                <span className="block font-semibold">{title}</span>
                <span className="block text-sm text-slate">{text}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}
