import { useState } from 'react'
import { Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout } from '../components/ToolShell'
import { readBytes, loadPdfJs } from '../lib/pdf'

type Line = { kind: 'same' | 'add' | 'del'; text: string }

/** LCS diff on lines: O(n*m) but page text is small (hundreds of lines). */
function diffLines(a: string[], b: string[]): Line[] {
  const n = a.length
  const m = b.length
  // Trim common prefix/suffix first to keep the DP table small.
  let start = 0
  while (start < n && start < m && a[start] === b[start]) start++
  let endA = n
  let endB = m
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const A = a.slice(start, endA)
  const B = b.slice(start, endB)
  const rows = A.length + 1
  const cols = B.length + 1
  const dp = new Uint32Array(rows * cols)
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      dp[i * cols + j] =
        A[i] === B[j] ? dp[(i + 1) * cols + j + 1] + 1 : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1])
    }
  }
  const out: Line[] = a.slice(0, start).map((t) => ({ kind: 'same' as const, text: t }))
  let i = 0
  let j = 0
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      out.push({ kind: 'same', text: A[i] })
      i++
      j++
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      out.push({ kind: 'del', text: A[i] })
      i++
    } else {
      out.push({ kind: 'add', text: B[j] })
      j++
    }
  }
  while (i < A.length) out.push({ kind: 'del', text: A[i++] })
  while (j < B.length) out.push({ kind: 'add', text: B[j++] })
  out.push(...a.slice(endA).map((t) => ({ kind: 'same' as const, text: t })))
  return out
}

async function extractLines(file: File): Promise<string[]> {
  const doc = await loadPdfJs(await readBytes(file))
  const lines: string[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    let current = ''
    let lastY: number | null = null
    for (const item of content.items as { str?: string; transform?: number[] }[]) {
      if (typeof item.str !== 'string' || !item.transform) continue
      const y = item.transform[5]
      if (lastY !== null && Math.abs(y - lastY) > 2) {
        if (current.trim()) lines.push(current.trim())
        current = ''
      }
      current += item.str + ' '
      lastY = y
    }
    if (current.trim()) lines.push(current.trim())
  }
  return lines
}

export default function CompareTool() {
  const [left, setLeft] = useState<File | null>(null)
  const [right, setRight] = useState<File | null>(null)
  const [lines, setLines] = useState<Line[] | null>(null)
  const [filter, setFilter] = useState<'changes' | 'all'>('changes')
  const [summary, setSummary] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')

  const doRun = async () => {
    if (!left || !right) return
    setRunning(true)
    setError('')
    setLines(null)
    try {
      const [a, b] = await Promise.all([extractLines(left), extractLines(right)])
      const result = diffLines(a, b)
      const added = result.filter((l) => l.kind === 'add').length
      const removed = result.filter((l) => l.kind === 'del').length
      setLines(result)
      setSummary(
        added + removed === 0
          ? 'Files are textually identical.'
          : `${added} line${added === 1 ? '' : 's'} added, ${removed} removed, ${result.length} total.`,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
    }
  }

  const downloadDiff = () => {
    if (!lines) return
    const text = lines
      .map((l) => (l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  ') + l.text)
      .join('\n')
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'diff.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  }

  const shown = lines ? (filter === 'changes' ? lines.filter((l) => l.kind !== 'same') : lines) : []

  return (
    <ToolLayout title="Compare PDFs" description="Text-level diff between two PDFs. Compare scanned files is not supported.">
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-400">Original</p>
            {left ? (
              <FileChips files={[left]} onClear={() => setLeft(null)} />
            ) : (
              <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setLeft(f[0])} />
            )}
          </div>
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-400">Revised</p>
            {right ? (
              <FileChips files={[right]} onClear={() => setRight(null)} />
            ) : (
              <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setRight(f[0])} />
            )}
          </div>
        </div>
        {error && <ErrorNote message={error} />}
        <Button onClick={doRun} loading={running} disabled={!left || !right}>
          Compare
        </Button>

        {lines && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{summary}</p>
              <div className="flex gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1 text-xs">
                {(['changes', 'all'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setFilter(f)}
                    className={`rounded px-2 py-1 ${filter === f ? 'bg-accent text-white' : 'text-ink-400'}`}
                  >
                    {f === 'changes' ? 'Changes only' : 'Full text'}
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-[32rem] overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono text-xs">
              {shown.length === 0 && <p className="text-ink-400">No differences.</p>}
              {shown.map((l, i) => (
                <div
                  key={i}
                  className={
                    l.kind === 'add'
                      ? 'bg-emerald-500/15 text-emerald-200'
                      : l.kind === 'del'
                        ? 'bg-red-500/15 text-red-300 line-through decoration-red-400/50'
                        : 'text-ink-400'
                  }
                >
                  <span className="mr-2 select-none opacity-60">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}</span>
                  {l.text}
                </div>
              ))}
            </div>
            <Button variant="ghost" onClick={downloadDiff}>
              <Download className="h-4 w-4" /> Download diff
            </Button>
          </div>
        )}
      </div>
    </ToolLayout>
  )
}
