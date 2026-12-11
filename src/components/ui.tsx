import { useCallback, useRef, useState, type ReactNode } from 'react'
import { UploadCloud, FileText, X, RotateCcw } from 'lucide-react'
import { formatBytes } from '../lib/pdf'

export function Dropzone({
  accept = 'application/pdf',
  multiple = true,
  onFiles,
  hint,
}: {
  accept?: string
  multiple?: boolean
  onFiles: (files: File[]) => void
  hint?: string
}) {
  const [over, setOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Choose files"
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => e.key === 'Enter' && inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const files = Array.from(e.dataTransfer.files)
        if (files.length) onFiles(multiple ? files : files.slice(0, 1))
      }}
      className={`flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-10 text-center transition-colors cursor-pointer ${
        over ? 'border-accent bg-accent-soft/60' : 'border-ink-600 bg-ink-900 hover:border-ink-400'
      }`}
    >
      <UploadCloud className="h-10 w-10 text-accent" strokeWidth={1.5} />
      <div>
        <p className="font-medium">Click or drop {multiple ? 'files' : 'a file'} here</p>
        <p className="mt-1 text-sm text-ink-400">{hint ?? 'Files never leave your device'}</p>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          if (files.length) onFiles(files)
          e.target.value = ''
        }}
      />
    </div>
  )
}

export function FileChips({
  files,
  onRemove,
  onClear,
}: {
  files: File[]
  onRemove?: (i: number) => void
  onClear?: () => void
}) {
  if (!files.length) return null
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm text-ink-400">
        <span>
          {files.length} file{files.length > 1 ? 's' : ''}
        </span>
        {onClear && (
          <button className="flex items-center gap-1 hover:text-white" onClick={onClear}>
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-2">
        {files.map((f, i) => (
          <li
            key={`${f.name}-${i}`}
            className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-850 py-1.5 pl-3 pr-1.5 text-sm"
          >
            <FileText className="h-4 w-4 shrink-0 text-accent" />
            <span className="max-w-52 truncate">{f.name}</span>
            <span className="text-ink-400">{formatBytes(f.size)}</span>
            {onRemove && (
              <button
                aria-label={`Remove ${f.name}`}
                className="rounded p-1 text-ink-400 hover:bg-ink-700 hover:text-white"
                onClick={() => onRemove(i)}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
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
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'ghost' | 'danger'
  disabled?: boolean
  loading?: boolean
  className?: string
}) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50'
  const styles = {
    primary: 'bg-accent text-white hover:bg-[#3d7bf0]',
    ghost: 'border border-ink-600 bg-ink-850 text-ink-300 hover:text-white hover:border-ink-400',
    danger: 'bg-red-500/90 text-white hover:bg-red-500',
  }[variant]
  return (
    <button className={`${base} ${styles} ${className}`} onClick={onClick} disabled={disabled || loading}>
      {loading && (
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
      )}
      {children}
    </button>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium uppercase tracking-wide text-ink-400">{label}</span>
      {children}
    </label>
  )
}

export const inputCls =
  'w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-white placeholder-ink-400 focus:border-accent focus:outline-none'

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputCls} ${props.className ?? ''}`} />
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
  return (
    <div className="flex gap-1 rounded-xl border border-ink-700 bg-ink-900 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            value === o.value ? 'bg-accent text-white' : 'text-ink-300 hover:text-white'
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
    <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
      {message}
    </div>
  )
}
