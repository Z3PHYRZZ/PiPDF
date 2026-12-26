import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { extractPdfText, outputBaseName, pdfTextToPlainText } from '../lib/textExtract'

export default function PdfToTextTool() {
  const [file, setFile] = useState<File | null>(null)
  const { running, progress, error, result, run, reset, cancel } = useToolRun()

  const doRun = () =>
    run(async (setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Extracting text...')
      // Same reading-order extraction as PDF-to-Markdown (columns, gaps,
      // hidden-text filtering), not raw content-stream order.
      const text = await extractPdfText(file, { onProgress: setProgress, signal })
      if (!text.hasText) {
        throw new Error(
          'This PDF has no text layer (it looks like a scan). Run OCR first, then extract text from the searchable PDF.',
        )
      }
      const full = pdfTextToPlainText(text)
      const blob = new Blob([full], { type: 'text/plain;charset=utf-8' })
      const warnings: string[] = []
      if (text.emptyPages) warnings.push(`${text.emptyPages} page${text.emptyPages > 1 ? 's' : ''} had no text layer and contributed nothing`)
      if (text.annotationCount) warnings.push(`${text.annotationCount} annotation${text.annotationCount > 1 ? 's/comments were' : '/comment was'} not included`)
      if (text.strippedHeaders) warnings.push('repeated headers/footers removed')
      if (text.suspiciousChars) warnings.push(`${text.suspiciousChars} characters could not be decoded (broken font encoding) and may show as placeholders`)
      return {
        filename: outputBaseName(file.name, 'extracted') + '.txt',
        bytes: null,
        blob,
        note: `${text.totalChars.toLocaleString()} characters extracted.${warnings.length ? ` Note: ${warnings.join('; ')}.` : ''}`,
      }
    })

  return (
    <ToolLayout title="PDF to Text" description="Extract the text layer of a PDF into a .txt file.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <div className="flex gap-2">
                <Button onClick={doRun} loading={running}>
                  Extract text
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
