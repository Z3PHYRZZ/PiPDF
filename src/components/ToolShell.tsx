import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Download, RotateCcw, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { downloadBytes, downloadBlob, formatBytes, sourceDerivedName } from '../lib/format'
import { assertNonEmptyOutput, describeError } from '../lib/errors'
import {
  cancelActiveRun,
  getRunState,
  getSourceFiles,
  registerClearRunError,
  setRunActive,
  setRunProgress,
  subscribeRunState,
  takeRunNotes,
} from '../lib/runState'
import { Button, ErrorNote } from './ui'

export type RunResult = {
  filename: string
  bytes: Uint8Array | null
  blob?: Blob
  note?: string
}

/**
 * Run state with a monotonic run token (H8): a second run, a reset, a cancel
 * or unmounting invalidates the in-flight run, so a stale result can never
 * land on changed inputs. The AbortSignal is passed to the run function so
 * worker/qpdf work can actually stop, not just be ignored.
 */
export function useToolRun() {
  const [running, setRunning] = useState(false)
  const [progress, setProgressState] = useState('')
  const [result, setResult] = useState<RunResult | null>(null)
  const [error, setError] = useState('')
  const tokenRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  // Navigating away mid-run: abort and invalidate, no setState after unmount.
  useEffect(
    () => () => {
      tokenRef.current++
      abortRef.current?.abort()
      registerClearRunError(null)
    },
    [],
  )

  // Changing the input file clears a stale run error (M8), via Dropzone /
  // FileChips calling clearRunError().
  useEffect(() => {
    registerClearRunError(() => setError(''))
  }, [])

  const run = useCallback(
    async (
      fn: (setProgress: (s: string) => void, signal: AbortSignal) => Promise<RunResult>,
    ) => {
      const token = ++tokenRef.current
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const current = () => tokenRef.current === token
      setRunning(true)
      setRunActive(true, () => abortRef.current?.abort())
      setError('')
      setResult(null)
      setProgressState('Working...')
      try {
        const r = await fn((s) => {
          if (current()) {
            setProgressState(s)
            setRunProgress(s)
          }
        }, controller.signal)
        if (!current()) return
        // Shared blank-success guardrail: never show "Done" for 0 bytes (H11).
        assertNonEmptyOutput(r.bytes, r.blob)
        if (!r.filename) throw new Error('The tool produced a file with no name. Try again.')
        // Source-derived download name for generic filenames (M9) and
        // disclosure notes collected during the run (M7/L3) — both from
        // the shared shell so every tool gets them.
        const toolId = window.location.pathname.match(/\/tool\/([^/]+)/)?.[1]
        const filename = sourceDerivedName(r.filename, getSourceFiles(toolId))
        const notes = takeRunNotes()
        const note = [r.note, ...notes].filter(Boolean).join(' ')
        setResult({ ...r, filename, note: note || undefined })
      } catch (e) {
        takeRunNotes()
        if (!current()) return
        if (controller.signal.aborted) {
          setError('Cancelled.')
        } else {
          setError(describeError(e))
        }
      } finally {
        setRunActive(false)
        if (current()) {
          setRunning(false)
          setProgressState('')
        }
      }
    },
    [],
  )

  const cancel = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const reset = useCallback(() => {
    tokenRef.current++
    abortRef.current?.abort()
    setResult(null)
    setError('')
    setProgressState('')
    setRunning(false)
  }, [])

  return {
    running,
    progress,
    result,
    error,
    run,
    reset,
    cancel,
    setResult,
    setError,
    setProgress: setProgressState,
  }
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
                downloadBlob(result.blob, result.filename)
              } else if (result.bytes) {
                downloadBytes(result.bytes, result.filename)
              }
            }}
          >
            <Download className="h-4 w-4" aria-hidden="true" /> Download
          </Button>
          <Button variant="ghost" onClick={onReset}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" /> Adjust and run again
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
  const runState = useSyncExternalStore(subscribeRunState, getRunState, () => ({
    active: false,
    progress: '',
    notes: [],
  }))
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <h1 className="text-3xl font-medium tracking-[-0.02em] sm:text-4xl">{title}</h1>
        <p className="mt-2 text-slate">{description}</p>
      </div>
      {runState.active && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-stadium border border-taupe bg-lifted px-5 py-3"
          role="status"
        >
          <p className="flex items-center gap-2 text-sm text-charcoal">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
            {runState.progress || 'Working...'}
          </p>
          {/* Every tool gets a Cancel button from the shell (M1); tools no
              longer need to wire their own. Main-thread work that cannot be
              interrupted discards its result on cancel. */}
          <Button variant="ghost" onClick={cancelActiveRun}>
            <X className="h-4 w-4" aria-hidden="true" /> Cancel
          </Button>
        </div>
      )}
      {/* Option controls disable mid-run in every tool (deferred H8): a
          disabled fieldset covers inputs/selects/buttons the tool renders,
          without per-tool wiring. The cancel bar above stays enabled. */}
      <fieldset disabled={runState.active} className="m-0 min-w-0 space-y-6 border-0 p-0">
        {children}
      </fieldset>
      {footer}
    </div>
  )
}

/**
 * Shared single-file input state (M8): owns the file, its derived data and
 * the preload error, with a load token so a slow load for file A can never
 * land on file B, and a full reset when the file is cleared or replaced.
 */
export function useFileInput<T>(load: (file: File) => Promise<T>) {
  const [file, setFileState] = useState<File | null>(null)
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const tokenRef = useRef(0)
  const loadRef = useRef(load)
  loadRef.current = load

  const setFile = useCallback((next: File | null) => {
    const token = ++tokenRef.current
    setFileState(next)
    setData(null)
    setError('')
    if (!next) {
      setLoading(false)
      return
    }
    setLoading(true)
    loadRef
      .current(next)
      .then((value) => {
        if (tokenRef.current === token) setData(value)
      })
      .catch((e) => {
        if (tokenRef.current === token) setError(describeError(e))
      })
      .finally(() => {
        if (tokenRef.current === token) setLoading(false)
      })
  }, [])

  return { file, setFile, data, error, loading }
}

export { ErrorNote }
