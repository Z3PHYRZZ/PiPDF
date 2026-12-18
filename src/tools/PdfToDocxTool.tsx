import { useState } from 'react'
import { FileText, Download, RotateCcw, Eye, Columns2 } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Segmented } from '../components/ui'
import { ToolLayout } from '../components/ToolShell'
import { readBytes, loadPdfJs, renderPageToBlob, formatBytes, downloadBytes } from '../lib/pdf'
import { convertPdfToDocx, type ConvertResult } from '../lib/docx/convert'
import type { PageStrategy } from '../lib/docx/types'

const STRATEGY_LABEL: Record<PageStrategy, string> = {
  object: 'Editable',
  ocr: 'OCR',
  visual: 'Image',
}

const STRATEGY_COLOR: Record<PageStrategy, string> = {
  object: 'text-emerald-300 border-emerald-500/40',
  ocr: 'text-amber-300 border-amber-500/40',
  visual: 'text-sky-300 border-sky-500/40',
}

export default function PdfToDocxTool() {
  const [file, setFile] = useState<File | null>(null)
  const [ocr, setOcr] = useState(true)
  const [pageBreak, setPageBreak] = useState(true)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ConvertResult | null>(null)
  const [originalPages, setOriginalPages] = useState<string[]>([])
  const [selected, setSelected] = useState(0)
  const [showOriginal, setShowOriginal] = useState(false)
  const [overrides, setOverrides] = useState<Record<number, PageStrategy>>({})

  const revokeOriginals = (urls: string[]) => {
    for (const url of urls) URL.revokeObjectURL(url)
  }

  const reset = () => {
    revokeOriginals(originalPages)
    setResult(null)
    setError('')
    setProgress('')
    setOriginalPages([])
    setSelected(0)
    setShowOriginal(false)
    setOverrides({})
  }

  const doRun = async () => {
    if (!file) return
    setRunning(true)
    setError('')
    setResult(null)
    revokeOriginals(originalPages)
    setOriginalPages([])
    setProgress('Reading PDF...')
    try {
      const bytes = await readBytes(file)
      const converted = await convertPdfToDocx(bytes, { ocr, pageBreak, overrides }, setProgress)
      // Render original pages for the side-by-side preview.
      setProgress('Rendering original pages...')
      const pdfjs = await loadPdfJs(new Uint8Array(bytes))
      const originals: string[] = []
      for (let p = 1; p <= pdfjs.numPages; p++) {
        const blob = await renderPageToBlob(pdfjs, p, 1.3, 'image/png')
        originals.push(URL.createObjectURL(blob))
      }
      setOriginalPages(originals)
      setResult(converted)
      setSelected(0)
      setProgress('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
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
    const name = (file.name.replace(/\.pdf$/i, '') || 'document') + '.docx'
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
            <label className="flex items-start gap-2 rounded-xl border border-ink-700 bg-ink-900 p-3 text-sm text-ink-300">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-[#4f8cff]" checked={ocr} onChange={(e) => setOcr(e.target.checked)} />
              <span>
                <strong className="text-ink-200">OCR scanned pages</strong>
                <span className="block text-ink-400">Recognise text inside images. Slower, only runs on pages with no text layer.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-xl border border-ink-700 bg-ink-900 p-3 text-sm text-ink-300">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-[#4f8cff]" checked={pageBreak} onChange={(e) => setPageBreak(e.target.checked)} />
              <span>
                <strong className="text-ink-200">One Word page per PDF page</strong>
                <span className="block text-ink-400">Matches the original pagination. Turn off to let text reflow.</span>
              </span>
            </label>
          </div>
          <p className="text-sm text-ink-400">
            Each page is analysed on its own. Text pages become editable Word content (formatting, tables, images preserved).
            Scanned pages get OCR text over the page image. Nothing is uploaded: files stay in your browser.
          </p>
          {progress && <p className="animate-pulse-soft text-sm text-accent">{progress}</p>}
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running}>
            <FileText className="h-4 w-4" /> Convert &amp; preview
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Summary bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <div className="min-w-0">
              <p className="font-semibold text-ink-100">{file.name.replace(/\.pdf$/i, '')}.docx</p>
              <p className="text-sm text-ink-400">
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
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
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
                  i === selected ? 'border-accent bg-accent/20 text-white' : STRATEGY_COLOR[p.strategy]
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
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-700 bg-ink-900 px-4 py-3 text-sm">
              <span className="text-ink-300">
                <strong className="text-ink-100">Page {current.page}:</strong> {current.reason}
                {current.images > 0 ? ` · ${current.images} image${current.images > 1 ? 's' : ''}` : ''}
                {current.tables > 0 ? ` · ${current.tables} table${current.tables > 1 ? 's' : ''}` : ''}
              </span>
              <span className="ml-auto flex items-center gap-2">
                <span className="text-xs text-ink-400">Override:</span>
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
                <span className="ml-auto text-xs text-ink-400">
                  Page {current.page} / {result.previews.length}
                </span>
              </div>
              <div className="overflow-auto rounded-2xl border border-ink-700 bg-ink-950 p-4">
                <div className="mx-auto" style={{ width: `${Math.min(100, 760)}px` }}>
                  {showOriginal ? (
                    <img
                      src={originalPages[selected]}
                      alt={`Original page ${current.page}`}
                      className="w-full rounded-lg border border-ink-700"
                    />
                  ) : (
                    <div
                      className="origin-top-left rounded-lg border border-ink-700 bg-white [zoom:0.92]"
                      style={{ width: `${current.width}pt`, height: `${current.height}pt` }}
                      dangerouslySetInnerHTML={{ __html: current.html }}
                    />
                  )}
                </div>
              </div>
            </div>
          )}

          {overrides && Object.keys(overrides).length > 0 && (
            <p className="text-xs text-ink-400">
              Strategy overrides apply on the next run. Click Convert &amp; preview again to regenerate with overrides.
            </p>
          )}
          {progress && <p className="animate-pulse-soft text-sm text-accent">{progress}</p>}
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
