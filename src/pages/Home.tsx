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
    <div className="mx-auto w-full max-w-6xl space-y-10">
      <section className="pt-4 text-center">
        <h1 className="mx-auto max-w-2xl text-3xl font-extrabold leading-tight sm:text-5xl">
          Every PDF tool you need, <span className="text-accent">in one place</span>
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-ink-400">
          Merge, split, compress, convert, edit and protect PDFs. Everything runs in your browser — your
          files never get uploaded anywhere.
        </p>
        <div className="mx-auto mt-6 max-w-2xl">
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
        <div className="mt-6 grid gap-3 text-left sm:grid-cols-3">
          {[
            { icon: ShieldCheck, title: '100% private', text: 'No server, no upload, no file retention.' },
            { icon: Zap, title: 'Fast', text: 'Work happens on your own CPU. No queue, no wait.' },
            { icon: WifiOff, title: 'Free forever', text: 'No account, no watermark, no paywall.' },
          ].map((f) => (
            <div key={f.title} className="rounded-xl border border-ink-800 bg-ink-900 p-4">
              <f.icon className="mb-2 h-5 w-5 text-accent" />
              <p className="font-semibold">{f.title}</p>
              <p className="text-sm text-ink-400">{f.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1.5">
            {(['All', ...categories] as const).map((c) => (
              <button
                key={c}
                onClick={() => setFilter(c as 'All' | ToolCategory)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  filter === c
                    ? 'bg-accent text-white'
                    : 'border border-ink-700 bg-ink-900 text-ink-300 hover:text-white'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
          <label className="relative block sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search tools"
              className="w-full rounded-lg border border-ink-700 bg-ink-900 py-2 pl-9 pr-3 text-sm placeholder-ink-400 focus:border-accent focus:outline-none"
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((t) => (
            <Link
              key={t.id}
              to={`/tool/${t.id}`}
              className="group flex items-start gap-3 rounded-2xl border border-ink-800 bg-ink-900 p-4 transition hover:border-accent/60 hover:bg-ink-850"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
                <Icon name={t.icon} className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1 font-semibold">
                  {t.name}
                  <ArrowRight className="h-3.5 w-3.5 opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-60" />
                </span>
                <span className="block text-sm text-ink-400">{t.description}</span>
              </span>
            </Link>
          ))}
        </div>
        {!list.length && (
          <p className="rounded-xl border border-ink-800 bg-ink-900 p-6 text-center text-ink-400">
            No tool matches "{q}".
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-ink-800 bg-ink-900 p-6">
        <h2 className="text-lg font-bold">How it works</h2>
        <ol className="mt-3 grid gap-4 sm:grid-cols-3">
          {[
            ['Pick a tool', 'Choose from 20 tools across organize, optimize, convert, edit and security.'],
            ['Drop your PDF', 'The file is read directly into this browser tab. It is never sent anywhere.'],
            ['Download the result', 'The PDF is rebuilt in memory and saved to your device.'],
          ].map(([title, text], i) => (
            <li key={title} className="flex gap-3">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-white">
                {i + 1}
              </span>
              <span>
                <span className="block font-semibold">{title}</span>
                <span className="block text-sm text-ink-400">{text}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}
