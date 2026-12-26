import { useEffect, useRef, useState } from 'react'
import { FileText, Download, RotateCcw, Eye, Columns2, ChevronLeft, ChevronRight } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Segmented } from '../components/ui'
import { ToolLayout } from '../components/ToolShell'
import { readBytes, loadPdfJs, renderPageToBlob, formatBytes, downloadBytes } from '../lib/pdf'
import { convertPdfToDocx, type ConvertResult } from '../lib/docx/convert'
import { outputBaseName } from '../lib/textExtract'
import type { PageStrategy } from '../lib/docx/types'

const STRATEGY_LABEL: Record<PageStrategy, string> = {
  object: 'Editable',
  ocr: 'OCR',
  visual: 'Image',
}

const STRATEGY_COLOR: Record<PageStrategy, string> = {
  object: 'text-success border-success/40',
  ocr: 'text-clay border-signal/40',
  visual: 'text-link border-link/40',
}

export default function PdfToDocxTool() {
  const [file, setFile] = useState<File | null>(null)
  const [ocr, setOcr] = useState(true)
  const [ocrLang, setOcrLang] = useState('eng')
  const [pageBreak, setPageBreak] = useState(true)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ConvertResult | null>(null)
  // Original pages render lazily, one at a time, only when viewed: rendering
  // every page up front was the memory peak on long documents, and a failure
  // there failed the whole conversion after the DOCX was already built (M1).
  const [originalUrl, setOriginalUrl] = useState('')
  const originalCache = useRef(new Map<number, string>())
  const pdfBytesRef = useRef<Uint8Array | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [selected, setSelected] = useState(0)
  const viewerRef = useRef<HTMLDivElement>(null)
  const [viewerW, setViewerW] = useState(0)
  const [showOriginal, setShowOriginal] = useState(false)

  // The preview page has a fixed point width; scale it to the visible
  // viewer width so it never clips on the right.
  useEffect(() => {
    const el = viewerRef.current
    if (!el) return
    const measure = () => setViewerW(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [result])
  const [overrides, setOverrides] = useState<Record<number, PageStrategy>>({})

  const revokeOriginals = () => {
    for (const url of originalCache.current.values()) URL.revokeObjectURL(url)
    originalCache.current.clear()
    setOriginalUrl('')
  }

  const reset = () => {
    abortRef.current?.abort()
    revokeOriginals()
    pdfBytesRef.current = null
    setResult(null)
    setError('')
    setProgress('')
    setSelected(0)
    setShowOriginal(false)
    setOverrides({})
  }

  // Render the selected original page on demand (cached per page).
  useEffect(() => {
    if (!showOriginal || !result || !pdfBytesRef.current) return
    const pageNo = result.previews[selected]?.page
    if (!pageNo) return
    const cached = originalCache.current.get(pageNo)
    if (cached) {
      setOriginalUrl(cached)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const pdfjs = await loadPdfJs(new Uint8Array(pdfBytesRef.current!))
        try {
          const blob = await renderPageToBlob(pdfjs, pageNo, 1.3, 'image/png')
          if (cancelled) return
          const url = URL.createObjectURL(blob)
          originalCache.current.set(pageNo, url)
          setOriginalUrl(url)
        } finally {
          await pdfjs.destroy().catch(() => {})
        }
      } catch {
        // Preview-only failure: the DOCX result stands.
        if (!cancelled) setOriginalUrl('')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [showOriginal, selected, result])

  const doRun = async () => {
    if (!file) return
    setRunning(true)
    setError('')
    setResult(null)
    revokeOriginals()
    setProgress('Reading PDF...')
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const bytes = await readBytes(file)
      pdfBytesRef.current = new Uint8Array(bytes)
      const converted = await convertPdfToDocx(
        bytes,
        { ocr, ocrLang, pageBreak, overrides, signal: controller.signal },
        setProgress,
      )
      setResult(converted)
      setSelected(0)
      setProgress('')
    } catch (e) {
      setError(
        controller.signal.aborted
          ? 'Cancelled.'
          : e instanceof Error
            ? e.message
            : String(e),
      )
    } finally {
      setRunning(false)
      setProgress('')
    }
  }

  const setPageStrategy = (page: number, strategy: PageStrategy) => {
    setOverrides((prev) => ({ ...prev, [page]: strategy }))
  }

  const download = () => {
    if (!result || !file) return
    const name = outputBaseName(file.name, 'document') + '.docx'
    downloadBytes(result.docx, name, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  }

  const current = result?.previews[selected]
  const editableCount = result ? Object.values(result.strategy).filter((s) => s === 'object').length : 0
  const fallbackCount = result ? result.previews.length - editableCount : 0

  return (
    <ToolLayout
      title="PDF to Word"
      description="Convert a PDF to an editable .docx: text with formatting, real tables, embedded images. Preview page by page before downloading."
    >
      {!file ? (
        <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
      ) : !result ? (
        <div className="space-y-5">
          <FileChips files={[file]} onClear={() => { setFile(null); reset() }} />
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex items-start gap-2 rounded-xl border border-taupe bg-lifted p-3 text-sm text-charcoal">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-signal" checked={ocr} onChange={(e) => setOcr(e.target.checked)} />
              <span>
                <strong className="text-charcoal">OCR scanned pages</strong>
                <span className="block text-slate">Recognise text inside images. Slower, only runs on pages with no text layer.</span>
                {ocr && (
                  <span className="mt-2 block" onClick={(e) => e.preventDefault()}>
                    <span className="mr-2 text-slate">Language</span>
                    <select
                      className="rounded-lg border border-taupe bg-lifted px-2 py-1 text-sm text-charcoal"
                      value={ocrLang}
                      onChange={(e) => setOcrLang(e.target.value)}
                      aria-label="OCR language"
                    >
                      <option value="eng">English</option>
                      <option value="msa">Malay</option>
                      <option value="ind">Indonesian</option>
                      <option value="spa">Spanish</option>
                      <option value="fra">French</option>
                      <option value="deu">German</option>
                      <option value="por">Portuguese</option>
                      <option value="ita">Italian</option>
                      <option value="nld">Dutch</option>
                      <option value="chi_sim">Chinese (Simplified)</option>
                      <option value="jpn">Japanese</option>
                      <option value="kor">Korean</option>
                      <option value="ara">Arabic</option>
                      <option value="hin">Hindi</option>
                      <option value="rus">Russian</option>
                    </select>
                  </span>
                )}
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-xl border border-taupe bg-lifted p-3 text-sm text-charcoal">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-signal" checked={pageBreak} onChange={(e) => setPageBreak(e.target.checked)} />
              <span>
                <strong className="text-charcoal">One Word page per PDF page</strong>
                <span className="block text-slate">Matches the original pagination. Turn off to let text reflow.</span>
              </span>
            </label>
          </div>
          <p className="text-sm text-slate">
            Each page is analysed on its own. Text pages become editable Word content (formatting, tables, images preserved).
            Scanned pages become editable OCR text (the page image is not retained on OCR pages; choose the Image strategy per page to keep it). Links are carried over; comments and vector diagrams are flagged in the result notes when they cannot be reproduced. Nothing is uploaded: files stay in your browser.
          </p>
          {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
          {error && <ErrorNote message={error} />}
          <div className="flex gap-2">
            <Button onClick={doRun} loading={running}>
              <FileText className="h-4 w-4" /> Convert &amp; preview
            </Button>
            {running && (
              <Button variant="ghost" onClick={() => abortRef.current?.abort()}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Summary bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-taupe bg-lifted p-4">
            <div className="min-w-0">
              <p className="font-semibold text-ink">{outputBaseName(file.name, 'document')}.docx</p>
              <p className="text-sm text-slate">
                {formatBytes(result.docx.length)} · {result.previews.length} pages · {editableCount} editable
                {fallbackCount > 0 ? ` · ${fallbackCount} image/OCR` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={download}>
                <Download className="h-4 w-4" /> Download .docx
              </Button>
              <Button variant="ghost" onClick={reset}>
                <RotateCcw className="h-4 w-4" /> Start over
              </Button>
            </div>
          </div>

          {result.notes.length > 0 && (
            <div className="rounded-cta border border-signal/30 bg-lifted px-4 py-3 text-sm text-clay">
              {result.notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </div>
          )}

          {/* Page selector + strategy badges */}
          <div className="flex flex-wrap gap-2">
            {result.previews.map((p, i) => (
              <button
                key={p.page}
                onClick={() => setSelected(i)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  i === selected ? 'border-signal bg-bone text-ink' : STRATEGY_COLOR[p.strategy]
                }`}
                title={p.reason}
              >
                {p.page}. {STRATEGY_LABEL[p.strategy]}
                {p.review ? ' ⚠' : ''}
              </button>
            ))}
          </div>

          {/* Why this page uses its strategy + manual override */}
          {current && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-taupe bg-lifted px-4 py-3 text-sm">
              <span className="text-charcoal">
                <strong className="text-ink">Page {current.page}:</strong> {current.reason}
                {current.images > 0 ? ` · ${current.images} image${current.images > 1 ? 's' : ''}` : ''}
                {current.tables > 0 ? ` · ${current.tables} table${current.tables > 1 ? 's' : ''}` : ''}
              </span>
              <span className="ml-auto flex items-center gap-2">
                <span className="text-xs text-slate">Override:</span>
                <Segmented
                  value={(overrides[current.page] ?? current.strategy) as PageStrategy}
                  onChange={(v) => setPageStrategy(current.page, v)}
                  options={[
                    { value: 'object', label: 'Editable' },
                    { value: 'ocr', label: 'OCR' },
                    { value: 'visual', label: 'Image' },
                  ]}
                />
              </span>
            </div>
          )}

          <p className="text-xs text-slate">
            The reconstructed preview applies Word-like margins and widths, but exact pagination depends on
            Word's font metrics and may differ slightly.
          </p>
          {/* Side-by-side preview */}
          {current && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Button variant={showOriginal ? 'ghost' : 'primary'} onClick={() => setShowOriginal(false)}>
                  <Columns2 className="h-4 w-4" /> Reconstructed
                </Button>
                <Button variant={showOriginal ? 'primary' : 'ghost'} onClick={() => setShowOriginal(true)}>
                  <Eye className="h-4 w-4" /> Original PDF
                </Button>
                <span className="ml-auto flex items-center gap-1">
                  <Button
                    variant="ghost"
                    className="h-7 px-2"
                    disabled={selected === 0}
                    onClick={() => setSelected((s) => Math.max(0, s - 1))}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <span className="min-w-16 text-center text-xs text-slate">
                    Page {current.page} / {result.previews.length}
                  </span>
                  <Button
                    variant="ghost"
                    className="h-7 px-2"
                    disabled={selected >= result.previews.length - 1}
                    onClick={() => setSelected((s) => Math.min(result.previews.length - 1, s + 1))}
                    aria-label="Next page"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </span>
              </div>
              <div ref={viewerRef} className="overflow-auto rounded-2xl border border-taupe bg-bone p-4">
                {showOriginal ? (
                  <img
                    src={originalUrl}
                    alt={`Original page ${current.page}`}
                    className="mx-auto max-w-full rounded-lg border border-taupe"
                  />
                ) : (
                  (() => {
                    // Scale the fixed-point page to the visible viewer width.
                    const pad = 32 // p-4 on both sides
                    const available = Math.max(0, (viewerW || current.width) - pad)
                    const natural = current.width * (96 / 72) // pt -> px
                    const scale = Math.min(1, available / natural)
                    const h = current.height * (96 / 72) * scale
                    return (
                      <div className="mx-auto" style={{ width: `${natural * scale}px`, height: `${h}px` }}>
                        <div
                          className="origin-top-left rounded-lg border border-taupe bg-lifted"
                          style={{
                            width: `${natural}px`,
                            height: `${current.height * (96 / 72)}px`,
                            transform: `scale(${scale})`,
                          }}
                          dangerouslySetInnerHTML={{ __html: current.html }}
                        />
                      </div>
                    )
                  })()
                )}
              </div>
            </div>
          )}

          {overrides && Object.keys(overrides).length > 0 && (
            <p className="text-xs text-slate">
              Strategy overrides apply on the next run. Click Convert &amp; preview again to regenerate with overrides.
            </p>
          )}
          {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
          {error && <ErrorNote message={error} />}
          {overrides && Object.keys(overrides).length > 0 && (
            <Button onClick={doRun} loading={running}>
              <FileText className="h-4 w-4" /> Convert &amp; preview again
            </Button>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
