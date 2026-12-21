import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs } from '../lib/pdf'

export default function PdfToTextTool() {
  const [file, setFile] = useState<File | null>(null)
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Extracting text...')
      const bytes = await readBytes(file)
      const doc = await loadPdfJs(bytes)
      const parts: string[] = []
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i)
        const content = await page.getTextContent()
        let lastY: number | null = null
        let text = ''
        for (const item of content.items as any[]) {
          if (item.str === undefined) continue
          if (lastY !== null && Math.abs(item.transform[5] - lastY) > 2) text += '\n'
          text += item.str + ' '
          lastY = item.transform[5]
        }
        parts.push(`--- Page ${i} ---\n${text.trim()}\n`)
        setProgress(`Page ${i} / ${doc.numPages}`)
      }
      const full = parts.join('\n\n')
      const blob = new Blob([full], { type: 'text/plain;charset=utf-8' })
      return {
        filename: (file.name.replace(/\.pdf$/i, '') || 'extracted') + '.txt',
        bytes: null,
        blob,
        note: `${full.length.toLocaleString()} characters extracted.`,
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
              {progress && <p className="animate-pulse-soft text-sm text-[#9a3a0a]">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Extract text
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
