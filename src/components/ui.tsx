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
      className={`flex flex-col items-center justify-center gap-3 rounded-stadium border-2 border-dashed p-10 text-center transition-colors cursor-pointer ${
        over ? 'border-signal bg-lifted' : 'border-taupe bg-lifted hover:border-slate'
      }`}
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
      <div className="flex items-center justify-between text-sm text-slate">
        <span>
          {files.length} file{files.length > 1 ? 's' : ''}
        </span>
        {onClear && (
          <button className="flex items-center gap-1 hover:text-ink" onClick={onClear}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Reset
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-2">
        {files.map((f, i) => (
          <li
            key={`${f.name}-${i}`}
            className="flex items-center gap-2 rounded-pill border border-taupe bg-lifted py-1.5 pl-4 pr-1.5 text-sm"
          >
            <FileText className="h-4 w-4 shrink-0 text-signal" aria-hidden="true" />
            <span className="max-w-52 truncate">{f.name}</span>
            <span className="text-slate">{formatBytes(f.size)}</span>
            {onRemove && (
              <button
                aria-label={`Remove ${f.name}`}
                className="rounded-full p-1 text-slate hover:bg-bone hover:text-ink"
                onClick={() => onRemove(i)}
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
    <div className="flex gap-1 rounded-pill border border-taupe bg-lifted p-1" role="group">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={`flex-1 rounded-pill px-3 py-2 text-sm font-medium transition ${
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
