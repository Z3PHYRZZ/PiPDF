import { useState } from 'react'
import { FileCode2, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { extractPdfText, outputBaseName } from '../lib/textExtract'
import { pdfTextToMarkdown } from '../lib/pdfToMarkdown'

export default function PdfToMarkdownTool() {
  const [file, setFile] = useState<File | null>(null)
  const [pageBreaks, setPageBreaks] = useState(true)
  const { running, progress, error, result, run, reset, cancel } = useToolRun()

  const doRun = () =>
    run(async (setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Extracting text...')
      const text = await extractPdfText(file, { onProgress: setProgress, signal })
      if (!text.hasText) {
        throw new Error(
          'This PDF has no text layer. Run OCR first, then convert the searchable PDF to Markdown.',
        )
      }
      setProgress('Building Markdown...')
      const markdown = pdfTextToMarkdown(text, { pageBreaks })
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const base = outputBaseName(file.name, 'document')
      const words = markdown.split(/\s+/).filter(Boolean).length
      const headings = markdown.split('\n').filter((l) => /^#{1,3} /.test(l)).length
      const warnings: string[] = []
      if (text.emptyPages) warnings.push(`${text.emptyPages} page${text.emptyPages > 1 ? 's' : ''} had no text layer (scans need OCR first)`)
      if (text.annotationCount) warnings.push(`${text.annotationCount} annotation${text.annotationCount > 1 ? 's/comments were' : '/comment was'} not included`)
      if (text.suspiciousChars) warnings.push(`${text.suspiciousChars} characters could not be decoded (broken font encoding) and may show as placeholders`)
      warnings.push('images and form fields are not included')
      return {
        filename: `${base}.md`,
        bytes: null,
        blob,
        note: `About ${words.toLocaleString()} words, ${headings} headings detected. Note: ${warnings.join('; ')}.`,
      }
    })

  return (
    <ToolLayout
      title="PDF to Markdown"
      description="Convert a PDF to Markdown, with headings inferred from font size."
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
              <label className="flex items-center gap-2 text-sm text-charcoal">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-signal"
                  checked={pageBreaks}
                  onChange={(e) => setPageBreaks(e.target.checked)}
                />
                Separate PDF pages with a horizontal rule
              </label>
              <p className="text-sm text-slate">
                Headings come from the text layer: lines at least 1.6× the body size become{' '}
                <code className="text-charcoal">#</code>, 1.35× become{' '}
                <code className="text-charcoal">##</code>, and short unpunctuated larger lines become{' '}
                <code className="text-charcoal">###</code>. Lists, simple tables and links are carried
                over; images are not. Scans need OCR first.
              </p>
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <div className="flex gap-2">
                <Button onClick={doRun} loading={running}>
                  <FileCode2 className="h-4 w-4" /> Convert to Markdown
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
