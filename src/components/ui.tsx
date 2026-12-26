import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { UploadCloud, FileText, X, RotateCcw, ChevronLeft, ChevronRight, GripVertical } from 'lucide-react'
import { formatBytes } from '../lib/format'
import { validateFiles } from '../lib/validation'
import { takePendingFiles } from '../lib/pendingFiles'
import {
  clearRunError,
  fileIdentity,
  getSourceFiles,
  isRunActive,
  registerSourceFiles,
  subscribeRunActive,
} from '../lib/runState'

function useRunActive(): boolean {
  return useSyncExternalStore(subscribeRunActive, isRunActive, () => false)
}

export function Dropzone({
  accept = 'application/pdf',
  multiple = true,
  onFiles,
  hint,
  disabled = false,
}: {
  accept?: string
  multiple?: boolean
  onFiles: (files: File[]) => void
  hint?: string
  disabled?: boolean
}) {
  const runActive = useRunActive()
  disabled = disabled || runActive
  const [over, setOver] = useState(false)
  const [rejected, setRejected] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const onFilesRef = useRef(onFiles)
  onFilesRef.current = onFiles
  const { id: toolId } = useParams()

  // Every entry path (picker, drop, home handoff) goes through the same
  // validation (H6): wrong types, renamed files, empty files and oversize
  // batches are rejected by name; valid siblings still go through.
  const acceptFiles = async (files: File[], fromPending = false) => {
    if (!files.length || disabled) return
    const picked = multiple ? files : files.slice(0, 1)
    const { valid, rejected: bad } = await validateFiles(picked, accept)
    const reasons = bad.map((r) => r.reason)
    let accepted = valid
    if (multiple && !fromPending) {
      // Duplicate detection (M10): the same file dropped twice used to
      // silently double its pages/files in the output. Identity is
      // name+size+lastModified, checked against the tool's current files
      // (registered by FileChips) and within this batch.
      const seen = new Set(getSourceFiles(toolId).map(fileIdentity))
      accepted = []
      for (const f of valid) {
        if (seen.has(fileIdentity(f))) {
          reasons.push(`${f.name} is already in the list, so it was skipped. Rename the copy if you really want it twice.`)
        } else {
          seen.add(fileIdentity(f))
          accepted.push(f)
        }
      }
    }
    setRejected(reasons)
    if (accepted.length) {
      // Changing the input clears a stale run error (M8).
      clearRunError()
      onFilesRef.current(accepted)
    }
  }
  const acceptRef = useRef(acceptFiles)
  acceptRef.current = acceptFiles

  // Consume files dropped on the home page and routed to this tool (H5).
  useEffect(() => {
    const pending = takePendingFiles(toolId)
    // Pending handoff is a fresh start for this tool: no duplicate check
    // against a stale registry from a previous visit.
    if (pending) void acceptRef.current(pending, true)
    // Mount only: takePendingFiles clears the stash synchronously.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label="Choose files"
        aria-disabled={disabled}
        onClick={() => !disabled && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            e.preventDefault() // Space must not scroll the page (L2)
            inputRef.current?.click()
          }
        }}
        onDragOver={(e) => {
          e.preventDefault()
          if (!disabled) setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          // Dropped folders arrive as zero-size pseudo-files (L2); name
          // them instead of letting them fail as "empty" downstream.
          const folders: string[] = []
          for (const item of Array.from(e.dataTransfer.items)) {
            const entry = item.webkitGetAsEntry?.()
            if (entry?.isDirectory) folders.push(entry.name)
          }
          if (folders.length) {
            setRejected(folders.map((name) => `"${name}" is a folder — drop the files inside it instead.`))
          }
          void acceptFiles(Array.from(e.dataTransfer.files).filter((f) => !folders.includes(f.name)))
        }}
        className={`flex flex-col items-center justify-center gap-3 rounded-stadium border-2 border-dashed p-10 text-center transition-colors ${
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
        } ${over ? 'border-signal bg-lifted' : 'border-taupe bg-lifted hover:border-slate'}`}
      >
        <UploadCloud className="h-10 w-10 text-signal" strokeWidth={1.5} aria-hidden="true" />
        <div>
          <p className="font-medium">Click or drop {multiple ? 'files' : 'a file'} here</p>
          <p className="mt-1 text-sm text-slate">{hint ?? 'Files never leave your device'}</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          className="hidden"
          onChange={(e) => {
            void acceptFiles(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
      </div>
      {rejected.map((reason) => (
        <ErrorNote key={reason} message={reason} />
      ))}
    </div>
  )
}

export function FileChips({
  files,
  onRemove,
  onClear,
  onReorder,
}: {
  files: File[]
  onRemove?: (i: number) => void
  onClear?: () => void
  /** Enables drag-to-reorder plus move buttons (M10). Tools whose output
   *  order follows chip order (Merge, Office, Images) pass this. */
  onReorder?: (files: File[]) => void
}) {
  const runActive = useRunActive()
  const { id: toolId } = useParams()
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  // Keep the shared source registry in sync: it drives duplicate detection
  // and source-derived download names (M9/M10).
  useEffect(() => {
    registerSourceFiles(toolId, files)
  }, [toolId, files])
  if (!files.length) return null
  const move = (from: number, to: number) => {
    if (!onReorder || to < 0 || to >= files.length || from === to) return
    const next = [...files]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    clearRunError()
    onReorder(next)
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm text-slate">
        <span>
          {files.length} file{files.length > 1 ? 's' : ''}
          {onReorder && files.length > 1 ? ' — drag to reorder' : ''}
        </span>
        {onClear && (
          <button className="flex items-center gap-1 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50" onClick={() => { clearRunError(); onClear() }} disabled={runActive}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Reset
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-2">
        {files.map((f, i) => (
          <li
            key={`${f.name}-${f.size}-${f.lastModified}-${i}`}
            draggable={!!onReorder && !runActive}
            onDragStart={() => setDragIndex(i)}
            onDragEnd={() => setDragIndex(null)}
            onDragOver={(e) => {
              if (onReorder) e.preventDefault()
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (dragIndex !== null) move(dragIndex, i)
              setDragIndex(null)
            }}
            className={`flex items-center gap-2 rounded-pill border border-taupe bg-lifted py-1.5 pl-4 pr-1.5 text-sm ${
              dragIndex === i ? 'opacity-50' : ''
            } ${onReorder ? 'cursor-grab' : ''}`}
          >
            {onReorder && files.length > 1 && (
              <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate" aria-hidden="true" />
            )}
            <FileText className="h-4 w-4 shrink-0 text-signal" aria-hidden="true" />
            <span className="max-w-52 truncate">{f.name}</span>
            <span className="text-slate">{formatBytes(f.size)}</span>
            {onReorder && files.length > 1 && (
              <>
                <button
                  aria-label={`Move ${f.name} earlier`}
                  className="rounded-full p-1 text-slate hover:bg-bone hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                  disabled={runActive || i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  aria-label={`Move ${f.name} later`}
                  className="rounded-full p-1 text-slate hover:bg-bone hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                  disabled={runActive || i === files.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </>
            )}
            {onRemove && (
              <button
                aria-label={`Remove ${f.name}`}
                className="rounded-full p-1 text-slate hover:bg-bone hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                disabled={runActive}
                onClick={() => { clearRunError(); onRemove(i) }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Secondary file picker (signature/watermark image) with the same magic-byte
 * validation as Dropzone. Raw <input type=file> in Sign/Watermark used to
 * bypass validation entirely, so a renamed file reached the embedder.
 */
export function ValidatedFileInput({
  accept,
  onFile,
  file,
}: {
  accept: string
  onFile: (file: File | null) => void
  file: File | null
}) {
  const runActive = useRunActive()
  const [rejected, setRejected] = useState<string[]>([])
  return (
    <div className="space-y-2">
      <input
        type="file"
        accept={accept}
        disabled={runActive}
        className={inputCls}
        onChange={async (e) => {
          const picked = e.target.files?.[0]
          e.target.value = ''
          if (!picked) return
          const { valid, rejected: bad } = await validateFiles([picked], accept)
          setRejected(bad.map((r) => r.reason))
          onFile(valid[0] ?? null)
        }}
      />
      {file && <p className="text-sm text-slate">Selected: {file.name} ({formatBytes(file.size)})</p>}
      {rejected.map((reason) => (
        <ErrorNote key={reason} message={reason} />
      ))}
    </div>
  )
}

export function Button({
  children,
  onClick,
  variant = 'primary',
  disabled,
  loading,
  className = '',
  'aria-label': ariaLabel,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'ghost' | 'danger'
  disabled?: boolean
  loading?: boolean
  className?: string
  'aria-label'?: string
}) {
  const base =
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-cta px-6 py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50'
  const styles = {
    primary: 'bg-ink text-canvas hover:bg-charcoal',
    ghost: 'border-[1.5px] border-ink bg-lifted text-ink hover:bg-bone',
    danger: 'bg-signal text-canvas hover:brightness-90',
  }[variant]
  return (
    <button className={`${base} ${styles} ${className}`} onClick={onClick} disabled={disabled || loading} aria-label={ariaLabel}>
      {loading && (
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
      )}
      {children}
    </button>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-bold uppercase tracking-[0.04em] text-slate">{label}</span>
      {children}
    </label>
  )
}

export const inputCls =
  'w-full rounded-cta border border-taupe bg-lifted px-4 py-3 text-sm text-ink placeholder-slate focus:border-signal focus:outline-none'

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const runActive = useRunActive()
  return <select {...props} disabled={props.disabled || runActive} className={`${inputCls} ${props.className ?? ''}`} />
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
}) {
  const runActive = useRunActive()
  return (
    <div className="flex gap-1 rounded-pill border border-taupe bg-lifted p-1" role="group">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          disabled={runActive}
          aria-pressed={value === o.value}
          className={`flex-1 rounded-pill px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
            value === o.value ? 'bg-ink text-canvas' : 'text-charcoal hover:bg-bone'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="rounded-cta border border-signal/40 bg-lifted px-4 py-3 text-sm text-clay"
    >
      {message}
    </div>
  )
}
