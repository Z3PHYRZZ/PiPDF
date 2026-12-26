import { useState } from 'react'
import { Wrench } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfLib } from '../lib/pdf'
import { repairPdfWithQpdf, QpdfError } from '../lib/qpdf'

export default function RepairTool() {
  const [file, setFile] = useState<File | null>(null)
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const bytes = new Uint8Array(await readBytes(file))
      // qpdf rewrites the file from the object graph, which rebuilds a broken
      // cross-reference table and drops unreachable objects.
      let out: Uint8Array
      try {
        out = await repairPdfWithQpdf(bytes)
      } catch (qpdfError) {
        // Encrypted / not-a-PDF verdicts are final: the pdf-lib fallback
        // cannot fix either, and wrapping them buries the Unlock route.
        if (qpdfError instanceof QpdfError && qpdfError.code !== 'failed') throw qpdfError
        // Fall back to pdf-lib: it can often re-serialize a file whose xref is
        // only mildly broken.
        try {
          const doc = await loadPdfLib(bytes)
          out = await doc.save({ useObjectStreams: true })
        } catch {
          throw new Error(
            `Both repair paths failed. qpdf: ${(qpdfError as Error).message}. The file may be truncated or encrypted.`,
          )
        }
      }
      return {
        filename: 'repaired.pdf',
        bytes: out,
        note: `${bytes.length} → ${out.length} bytes after rewriting.`,
      }
    })

  return (
    <ToolLayout
      title="Repair PDF"
      description="Rewrite a damaged PDF to rebuild its cross-reference table and drop stray objects."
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
              <p className="rounded-xl border border-taupe bg-lifted p-3 text-sm text-slate">
                Repair rewrites the file structure. It cannot recover content that is missing from the
                file, and it cannot decrypt a password-protected PDF.
              </p>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <Wrench className="h-4 w-4" /> Repair PDF
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
