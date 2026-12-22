import { useState } from 'react'
import { ScanText, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, renderPageToCanvas, PDFDocument, rgb } from '../lib/pdf'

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

export default function OcrTool() {
  const [file, setFile] = useState<File | null>(null)
  const [lang, setLang] = useState('eng')
  const [dpi, setDpi] = useState(300)
  const [mode, setMode] = useState<'searchable' | 'text'>('searchable')
  const langScript = LANGS.find((l) => l.code === lang)?.script ?? 'latin'
  const searchableAvailable = langScript === 'latin'
  const effectiveMode = searchableAvailable ? mode : 'text'
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Loading OCR engine...')
      const Tesseract = await import('tesseract.js')
      const worker = await Tesseract.createWorker(lang, 1, {
        logger: (m: { status: string; progress?: number }) => {
          if (m.status === 'recognizing text' && typeof m.progress === 'number') {
            setProgress(`Recognizing text... ${(m.progress * 100).toFixed(0)}%`)
          }
        },
      })
      try {
        const bytes = await readBytes(file)
        const pdfjs = await loadPdfJs(bytes)
        const scale = dpi / 72
        const out = await PDFDocument.create()
        const textParts: string[] = []
        const font = await out.embedFont('Helvetica')

        for (let i = 1; i <= pdfjs.numPages; i++) {
          setProgress(`Page ${i} / ${pdfjs.numPages}: rendering`)
          const canvas = await renderPageToCanvas(pdfjs, i, scale)
          setProgress(`Page ${i} / ${pdfjs.numPages}: OCR`)
          const { data } = await worker.recognize(canvas, {}, { blocks: true })
          textParts.push(`--- Page ${i} ---\n${data.text.trim()}`)

          if (effectiveMode === 'searchable') {
            // Embed the page image, then place every recognized word as
            // invisible text at its own position so the text is selectable.
            const jpegBlob = await new Promise<Blob | null>((res) =>
              canvas.toBlob(res, 'image/jpeg', 0.82),
            )
            if (!jpegBlob) throw new Error('Failed to encode page image.')
            const jpeg = new Uint8Array(await jpegBlob.arrayBuffer())
            const img = await out.embedJpg(jpeg)
            const pageW = canvas.width / scale
            const pageH = canvas.height / scale
            const page = out.addPage([pageW, pageH])
            page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH })

            for (const block of data.blocks ?? []) {
              for (const para of block.paragraphs) {
                for (const line of para.lines) {
                  for (const word of line.words) {
                    if (!word.text.trim()) continue
                    // Helvetica is WinAnsi-only; skip words it cannot encode
                    // instead of writing garbage into the text layer.
                    try {
                      font.encodeText(word.text)
                    } catch {
                      continue
                    }
                    const { x0, y0, x1, y1 } = word.bbox
                    const w = (x1 - x0) / scale
                    const h = (y1 - y0) / scale
                    if (w <= 0 || h <= 0) continue
                    let size = h * 0.85
                    // Fit the word into its box width.
                    const measured = font.widthOfTextAtSize(word.text, size)
                    if (measured > w && measured > 0) size *= w / measured
                    if (size < 1) size = 1
                    page.drawText(word.text, {
                      x: x0 / scale,
                      y: pageH - y1 / scale + (h - size) / 2,
                      size,
                      font,
                      color: rgb(0, 0, 0),
                      opacity: 0,
                    })
                  }
                }
              }
            }
          }
        }

        if (effectiveMode === 'text') {
          const blob = new Blob([textParts.join('\n\n')], { type: 'text/plain;charset=utf-8' })
          return {
            filename: (file.name.replace(/\.pdf$/i, '') || 'ocr') + '.txt',
            bytes: null,
            blob,
            note: searchableAvailable
              ? `${textParts.join(' ').length.toLocaleString()} characters recognized.`
              : `${textParts.join(' ').length.toLocaleString()} characters recognized. Text output only: this script needs a Unicode font the searchable layer cannot embed.`,
          }
        }

        const saved = await out.save({ useObjectStreams: true })
        return {
          filename: 'searchable.pdf',
          bytes: saved,
          note: `Invisible text layer added to ${pdfjs.numPages} pages.`,
        }
      } finally {
        await worker.terminate()
      }
    })

  return (
    <ToolLayout
      title="OCR PDF"
      description="Recognize text in scanned pages and add a searchable, selectable layer."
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
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Render DPI (higher = better OCR, slower)">
                  <input
                    type="number"
                    min={150}
                    max={600}
                    className={inputCls}
                    value={dpi}
                    onChange={(e) => setDpi(Math.max(150, Math.min(600, Number(e.target.value) || 300)))}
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
                    Searchable PDF (image + invisible text)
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
                OCR runs entirely in your browser. The first run downloads the language data (about 10-25 MB),
                which the browser caches afterwards. Expect roughly 5-20 seconds per page.
              </p>
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <ScanText className="h-4 w-4" /> Run OCR
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
