import { useCallback, useRef, useState } from 'react'
import { Download, RotateCcw } from 'lucide-react'
import type { ReactNode } from 'react'
import { downloadBytes, formatBytes } from '../lib/pdf'
import { Button, ErrorNote } from './ui'

export type RunResult = {
  filename: string
  bytes: Uint8Array | null
  blob?: Blob
  note?: string
}

export function useToolRun() {
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState('')
  const [result, setResult] = useState<RunResult | null>(null)
  const [error, setError] = useState('')
  const resultRef = useRef<RunResult | null>(null)
  resultRef.current = result
  const run = useCallback(async (fn: (setProgress: (s: string) => void) => Promise<RunResult>) => {
    setRunning(true)
    setError('')
    setResult(null)
    setProgress('Working...')
    try {
      const r = await fn(setProgress)
      setResult(r)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
      setProgress('')
    }
  }, [])
  const reset = useCallback(() => {
    setResult(null)
    setError('')
    setProgress('')
  }, [])
  return { running, progress, result, error, run, reset, setResult, setError }
}

export function ResultCard({ result, onReset }: { result: RunResult; onReset: () => void }) {
  const size = result.bytes ? formatBytes(result.bytes.length) : result.blob ? formatBytes(result.blob.size) : null
  return (
    <div className="rounded-stadium bg-lifted p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-signal" aria-hidden="true" />
            Done, {result.filename}
          </p>
          {size && <p className="mt-0.5 text-sm text-slate">{size}</p>}
          {result.note && <p className="mt-1 text-sm text-charcoal">{result.note}</p>}
        </div>
        <div className="flex gap-2">
          <Button
            onClick={() => {
              if (result.blob) {
                const url = URL.createObjectURL(result.blob)
                const a = document.createElement('a')
                a.href = url
                a.download = result.filename
                a.click()
                setTimeout(() => URL.revokeObjectURL(url), 4000)
              } else if (result.bytes) {
                downloadBytes(result.bytes, result.filename)
              }
            }}
          >
            <Download className="h-4 w-4" aria-hidden="true" /> Download
          </Button>
          <Button variant="ghost" onClick={onReset}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> Start over
          </Button>
        </div>
      </div>
    </div>
  )
}

export function ToolLayout({
  title,
  description,
  children,
  footer,
}: {
  title: string
  description: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <h1 className="text-3xl font-medium tracking-[-0.02em] sm:text-4xl">{title}</h1>
        <p className="mt-2 text-slate">{description}</p>
      </div>
      {children}
      {footer}
    </div>
  )
}

export { ErrorNote }
