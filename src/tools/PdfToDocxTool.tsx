import { useState } from 'react'
import { FileText, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { bodyFontSize, extractPdfText, isHeading, toParagraphs } from '../lib/textExtract'
import { renderPageToBlob, loadPdfJs, readBytes } from '../lib/pdf'
import { zipAndDownload } from '../lib/zip'

type Mode = 'text' | 'images' | 'smart'

export default function PdfToDocxTool() {
  const [file, setFile] = useState<File | null>(null)
  const [mode, setMode] = useState<Mode>('smart')
  const [pageBreak, setPageBreak] = useState(true)
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      const { Document, Packer, Paragraph, TextRun, ImageRun, PageBreak, HeadingLevel } = await import('docx')
      const ext = file.name.replace(/\.pdf$/i, '') || 'document'

      setProgress('Reading text...')
      const text = await extractPdfText(file)
      const body = bodyFontSize(text)
      const useText = mode === 'text' || (mode === 'smart' && text.hasText)

      if (!useText) {
        // Image mode: each page becomes a picture in the document, which keeps
        // layout exactly but is not editable text.
        setProgress('Rendering pages...')
        const pdf = await loadPdfJs(await readBytes(file))
        const children: unknown[] = []
        for (let p = 1; p <= pdf.numPages; p++) {
          setProgress(`Rendering page ${p} / ${pdf.numPages}`)
          const blob = await renderPageToBlob(pdf, p, 2, 'image/png')
          const data = new Uint8Array(await blob.arrayBuffer())
          const page = await pdf.getPage(p)
          const vp = page.getViewport({ scale: 1 })
          const widthPx = 600
          children.push(
            new Paragraph({
              children: [
                new ImageRun({
                  data,
                  type: 'png',
                  transformation: { width: widthPx, height: Math.round((widthPx * vp.height) / vp.width) },
                }),
              ],
              pageBreakBefore: pageBreak && p > 1,
            }),
          )
        }
        const doc = new Document({ sections: [{ children: children as never[] }] })
        const blob = await Packer.toBlob(doc)
        return {
          filename: `${ext}-images.docx`,
          bytes: null,
          blob,
          note: `${pdf.numPages} pages embedded as images. Layout preserved, text not editable.`,
        }
      }

      setProgress('Building document...')
      const children: unknown[] = []
      text.pages.forEach((page, pageIndex) => {
        const paragraphs = toParagraphs(page.lines, body)
        paragraphs.forEach((group, i) => {
          const first = group[0] ?? ''
          const readback = page.lines.find((l) => l.text === first)
          const heading = readback ? isHeading(readback, body) : false
          const style = readback && readback.size >= body * 1.6 ? 'Heading1' : 'Heading2'
          children.push(
            new Paragraph({
              children: [new TextRun({ text: group.join(' '), bold: heading || undefined })],
              heading: heading ? (style === 'Heading1' ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2) : undefined,
              spacing: { after: heading ? 160 : 100 },
              pageBreakBefore: pageBreak && pageIndex > 0 && i === 0,
            }),
          )
        })
        if (!page.lines.length) {
          children.push(
            new Paragraph({
              children: [new TextRun({ text: `(page ${page.page} contained no extractable text)`, italics: true })],
              pageBreakBefore: pageBreak && pageIndex > 0,
            }),
          )
        }
      })

      const doc = new Document({ sections: [{ children: children as never[] }] })
      const blob = await Packer.toBlob(doc)
      const words = text.pages.reduce(
        (sum, p) => sum + p.lines.reduce((s, l) => s + l.text.split(/\s+/).length, 0),
        0,
      )
      return {
        filename: `${ext}.docx`,
        bytes: null,
        blob,
        note: `About ${words.toLocaleString()} words, ${text.pages.length} pages. Headings detected from font size.`,
      }
    })

  return (
    <ToolLayout
      title="PDF to Word"
      description="Convert a PDF to a .docx file with real, editable text."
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
              <Field label="Conversion">
                <Segmented
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: 'smart', label: 'Auto' },
                    { value: 'text', label: 'Text' },
                    { value: 'images', label: 'Page images' },
                  ]}
                />
              </Field>
              <p className="text-sm text-ink-400">
                <strong className="text-ink-300">Auto</strong> uses real text when the PDF has a text layer
                and falls back to page images for scans.
                <strong className="mx-1 text-ink-300">Text</strong> gives editable, reflowable paragraphs.
                <strong className="mx-1 text-ink-300">Page images</strong> keeps the exact layout but the
                text is not editable.
              </p>
              <label className="flex items-center gap-2 text-sm text-ink-300">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[#4f8cff]"
                  checked={pageBreak}
                  onChange={(e) => setPageBreak(e.target.checked)}
                />
                Start each PDF page on a new Word page
              </label>
              {progress && <p className="animate-pulse-soft text-sm text-accent">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <FileText className="h-4 w-4" /> Convert to Word
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
