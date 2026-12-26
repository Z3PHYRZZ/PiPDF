import { useEffect, useRef, useState } from 'react'
import { ScanText } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, renderPageToCanvas, parseRanges, clampRenderScale as clampSharedRenderScale } from '../lib/pdf'
import { addSearchableTextLayer, type OcrWord } from '../lib/ocrSearchable'
import { clampRenderScale } from '../lib/renderBudget'
// Self-hosted OCR engine: worker + WASM core ship with the app (same
// origin, so COEP cannot block them and they work offline once cached).
// Only language data still downloads on first use (see copy below).
import workerUrl from 'tesseract.js/dist/worker.min.js?url'
import coreSimdUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url'
import coreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url'

// script: 'latin' languages can use the searchable layer (WinAnsi encoding);
// CJK and Arabic need fonts pdf-lib cannot embed here, so those languages
// offer text output only.
const LANGS = [
  { code: 'eng', label: 'English', script: 'latin' },
  { code: 'msa', label: 'Malay', script: 'latin' },
  { code: 'ind', label: 'Indonesian', script: 'latin' },
  { code: 'chi_sim', label: 'Chinese (Simplified)', script: 'cjk' },
  { code: 'jpn', label: 'Japanese', script: 'cjk' },
  { code: 'ara', label: 'Arabic', script: 'rtl' },
]

/** Minimal WebAssembly SIMD feature check (v128 opcode validation). */
function wasmSimdSupported(): boolean {
  try {
    return WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65,
        0, 253, 15, 253, 98, 11,
      ]),
    )
  } catch {
    return false
  }
}

const MIN_WORD_CONFIDENCE = 35

export default function OcrTool() {
  const [file, setFile] = useState<File | null>(null)
  const [lang, setLang] = useState('eng')
  const [secondLang, setSecondLang] = useState('')
  const [dpi, setDpi] = useState('300')
  const [pagesInput, setPagesInput] = useState('')
  const [mode, setMode] = useState<'searchable' | 'text'>('searchable')
  const workerRef = useRef<{ terminate: () => Promise<unknown> } | null>(null)
  const currentPageRef = useRef('')
  const langs = [lang, secondLang].filter(Boolean)
  const searchableAvailable = langs.every(
    (code) => LANGS.find((l) => l.code === code)?.script === 'latin',
  )
  const effectiveMode = searchableAvailable ? mode : 'text'
  const { running, progress, error, result, run, reset, cancel } = useToolRun()

  // Navigating away mid-OCR must not leave the worker running.
  useEffect(
    () => () => {
      workerRef.current?.terminate().catch(() => {})
      workerRef.current = null
    },
    [],
  )

  const doRun = () =>
    run(async (setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      const dpiValue = Math.max(150, Math.min(600, Number(dpi) || 300))
      setProgress('Opening PDF...')
      const bytes = new Uint8Array(await readBytes(file))
      const pdfjs = await loadPdfJs(bytes)
      try {
        const selected = pagesInput.trim()
          ? parseRanges(pagesInput, pdfjs.numPages)
          : Array.from({ length: pdfjs.numPages }, (_, i) => i + 1)
        if (!selected.length) {
          throw new Error(`No pages in "${pagesInput}" match this ${pdfjs.numPages}-page PDF.`)
        }
        const existingTextPages: number[] = []
        if (effectiveMode === 'searchable') {
          for (const i of selected) {
            const page = await pdfjs.getPage(i)
            try {
              const content = await page.getTextContent()
              const chars = content.items.reduce(
                (sum, item) => sum + ('str' in item ? item.str.trim().length : 0),
                0,
              )
              if (chars >= 200) existingTextPages.push(i)
            } finally {
              page.cleanup()
            }
          }
        }
        const pagesToOcr = selected.filter((i) => !existingTextPages.includes(i))
        const textParts: string[] = []
        const wordsByPage: OcrWord[][] = Array.from({ length: pdfjs.numPages }, () => [])
        let recognizedChars = 0
        let lowConfidenceWords = 0
        let pagesWithoutWordBoxes = 0
        const clampedPages: { page: number; dpi: number }[] = []

        if (pagesToOcr.length) {
          setProgress('Loading OCR engine...')
          const Tesseract = await import('tesseract.js')
          let worker: Awaited<ReturnType<typeof Tesseract.createWorker>>
          try {
            worker = await Tesseract.createWorker(langs.join('+'), 1, {
              workerPath: workerUrl,
              corePath: wasmSimdSupported() ? coreSimdUrl : coreUrl,
              logger: (m: { status: string; progress?: number }) => {
                if (m.status === 'recognizing text' && typeof m.progress === 'number') {
                  setProgress(
                    `${currentPageRef.current}: OCR ${(m.progress * 100).toFixed(0)}%`,
                  )
                }
              },
            })
          } catch (e) {
            throw new Error(
              `The OCR engine or language data could not load (${e instanceof Error ? e.message : String(e)}). ` +
                'Language data downloads on first use, so check your connection and try again.',
            )
          }
          workerRef.current = worker
          const onAbort = () => {
            worker.terminate().catch(() => {})
          }
          signal.addEventListener('abort', onAbort)
          try {
            for (const i of pagesToOcr) {
              if (signal.aborted) throw new Error('Cancelled.')
              currentPageRef.current = `Page ${i} / ${pdfjs.numPages}`
              setProgress(`${currentPageRef.current}: rendering`)
              const page = await pdfjs.getPage(i)
              const viewport = page.getViewport({ scale: 1 })
              page.cleanup()
              const budget = clampRenderScale(viewport.width, viewport.height, dpiValue / 72)
              // renderPageToCanvas applies its own canvas clamp; word boxes
              // must divide by the scale actually rendered at.
              const renderScale = clampSharedRenderScale(viewport.width, viewport.height, budget.scale)
              if (budget.clamped || renderScale < budget.scale) {
                clampedPages.push({ page: i, dpi: Math.round(renderScale * 72) })
              }
              const canvas = await renderPageToCanvas(pdfjs, i, renderScale)
              setProgress(`${currentPageRef.current}: OCR`)
              const { data } = await worker.recognize(canvas, {}, { blocks: true })
              canvas.width = 0
              canvas.height = 0
              if (signal.aborted) throw new Error('Cancelled.')
              textParts.push(`--- Page ${i} ---\n${data.text.trim()}`)
              recognizedChars += data.text.trim().length
              const words: OcrWord[] = []
              if (!data.blocks?.length && data.text.trim()) pagesWithoutWordBoxes++
              for (const block of data.blocks ?? []) {
                for (const para of block.paragraphs) {
                  for (const line of para.lines) {
                    for (const word of line.words) {
                      if (!word.text.trim()) continue
                      if (typeof word.confidence === 'number' && word.confidence < MIN_WORD_CONFIDENCE) {
                        lowConfidenceWords++
                        continue
                      }
                      words.push({
                        text: word.text,
                        bbox: {
                          x0: word.bbox.x0 / renderScale,
                          y0: word.bbox.y0 / renderScale,
                          x1: word.bbox.x1 / renderScale,
                          y1: word.bbox.y1 / renderScale,
                        },
                      })
                    }
                  }
                }
              }
              wordsByPage[i - 1] = words
            }
          } finally {
            signal.removeEventListener('abort', onAbort)
            workerRef.current = null
            await worker.terminate().catch(() => {})
          }
        }

        const sharedNotes: string[] = []
        if (clampedPages.length) {
          sharedNotes.push(
            `Page(s) ${clampedPages.map((c) => `${c.page} (${c.dpi} DPI)`).join(', ')} rendered below ${dpiValue} DPI to stay within browser canvas limits.`,
          )
        }
        if (lowConfidenceWords) {
          sharedNotes.push(`${lowConfidenceWords} low-confidence word(s) omitted from the text layer.`)
        }

        if (effectiveMode === 'text') {
          const blob = new Blob([textParts.join('\n\n')], { type: 'text/plain;charset=utf-8' })
          const notes = [
            recognizedChars
              ? `${recognizedChars.toLocaleString()} characters recognized.`
              : 'No text was recognized on the selected pages.',
            ...sharedNotes,
          ]
          if (!searchableAvailable) {
            notes.push('Text output only: this script needs a Unicode font the searchable layer cannot embed.')
          }
          return {
            filename: (file.name.replace(/\.pdf$/i, '') || 'ocr') + '.txt',
            bytes: null,
            blob,
            note: notes.join(' '),
          }
        }

        const layered = await addSearchableTextLayer(bytes, wordsByPage)
        const notes: string[] = []
        if (layered.placedWords) {
          notes.push(
            `Invisible text layer added on top of the original pages (${layered.placedWords.toLocaleString()} words); original content, links and annotations preserved.`,
          )
        } else if (!existingTextPages.length) {
          notes.push('No text was recognized; the original PDF is returned unchanged.')
        }
        if (existingTextPages.length) {
          notes.push(
            `Page(s) ${existingTextPages.join(', ')} already had searchable text and were left untouched.`,
          )
        }
        if (pagesInput.trim()) notes.push(`Only page(s) ${selected.join(', ')} were processed.`)
        if (layered.skippedWords) {
          notes.push(`${layered.skippedWords} word(s) could not be encoded in the layer font and were omitted.`)
        }
        if (layered.deaccentedWords) {
          notes.push(`${layered.deaccentedWords} word(s) had accents stripped to fit the layer font.`)
        }
        if (pagesWithoutWordBoxes) {
          notes.push(
            `${pagesWithoutWordBoxes} page(s) produced text without word positions, so nothing could be placed there.`,
          )
        }
        const emptyOcrPages = layered.emptyPages.filter(
          (i) => selected.includes(i) && !existingTextPages.includes(i),
        )
        if (emptyOcrPages.length && layered.placedWords) {
          notes.push(`No words recognized on page(s) ${emptyOcrPages.join(', ')}.`)
        }
        notes.push(...sharedNotes)
        return {
          filename: (file.name.replace(/\.pdf$/i, '') || 'ocr') + '-searchable.pdf',
          bytes: layered.placedWords ? layered.bytes : bytes,
          note: notes.join(' '),
        }
      } finally {
        await pdfjs.destroy().catch(() => {})
      }
    })

  return (
    <ToolLayout
      title="OCR PDF"
      description="Recognize text in scanned pages and add a searchable, selectable layer on top of the original pages."
    >
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Language">
                  <select className={inputCls} value={lang} onChange={(e) => setLang(e.target.value)}>
                    {LANGS.map((l) => (
                      <option key={l.code} value={l.code}>{l.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Second language (optional)">
                  <select className={inputCls} value={secondLang} onChange={(e) => setSecondLang(e.target.value)}>
                    <option value="">None</option>
                    {LANGS.filter((l) => l.code !== lang).map((l) => (
                      <option key={l.code} value={l.code}>{l.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Render DPI (higher = better OCR, slower)">
                  <input
                    type="number" min={150} max={600} className={inputCls} value={dpi}
                    onChange={(e) => setDpi(e.target.value)}
                    onBlur={() => setDpi(String(Math.max(150, Math.min(600, Number(dpi) || 300))))}
                  />
                </Field>
                <Field label="Pages (blank = all, e.g. 1-3,5)">
                  <input
                    type="text" className={inputCls} value={pagesInput}
                    placeholder="All pages"
                    onChange={(e) => setPagesInput(e.target.value)}
                  />
                </Field>
              </div>
              <Field label="Output">
                <select
                  className={inputCls}
                  value={effectiveMode}
                  onChange={(e) => setMode(e.target.value as 'searchable' | 'text')}
                >
                  <option value="searchable" disabled={!searchableAvailable}>
                    Searchable PDF (original pages + invisible text)
                  </option>
                  <option value="text">Plain text file</option>
                </select>
              </Field>
              {!searchableAvailable && (
                <p className="rounded-xl border border-taupe bg-lifted p-3 text-sm text-clay">
                  The searchable layer needs a Unicode font that cannot be embedded here, so this
                  language outputs plain text only.
                </p>
              )}
              <p className="rounded-xl border border-taupe bg-lifted p-3 text-sm text-slate">
                OCR runs in your browser and your document never leaves it. The engine ships with
                this site; only the language data (about 2-15 MB per language) downloads from a
                CDN on first use and is cached afterwards. Expect roughly 5-20 seconds per page.
              </p>
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <div className="flex gap-2">
                <Button onClick={doRun} loading={running}>
                  <ScanText className="h-4 w-4" /> Run OCR
                </Button>
                {running && (
                  <Button variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
