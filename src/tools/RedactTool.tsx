import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, formatBytes } from '../lib/pdf'
import { redactPdf } from '../lib/redact'

export default function RedactTool() {
  const [file, setFile] = useState<File | null>(null)
  const [terms, setTerms] = useState('')
  const [blackBoxes, setBlackBoxes] = useState(false)
  const [report, setReport] = useState<{ found: Record<string, number>; pagesTouched: number; keptChars: number } | null>(null)
  const { running, progress, error, result, run, reset, setError } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      const patterns = terms
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean)
      if (!patterns.length) throw new Error('Enter at least one term to redact.')
      const bytes = new Uint8Array(await readBytes(file))
      const outcome = await redactPdf(bytes, { patterns, blackBoxes }, setProgress)
      setReport({ found: outcome.found, pagesTouched: outcome.pagesTouched, keptChars: outcome.keptChars })
      const total = Object.values(outcome.found).reduce((a, b) => a + b, 0)
      return {
        filename: (file.name.replace(/\.pdf$/i, '') || 'document') + '-redacted.pdf',
        bytes: outcome.bytes,
        note: `${total} occurrence(s) removed across ${outcome.pagesTouched} page(s). Verified: none of the terms remain in the text. ${formatBytes(bytes.length)} → ${formatBytes(outcome.bytes.length)}.`,
      }
    })

  return (
    <ToolLayout
      title="Redact PDF"
      description="Permanently remove text from the file, then verify it is really gone."
    >
      {result ? (
        <>
          <ResultCard result={result} onReset={reset} />
          {report && (
            <div className="rounded-2xl border border-ink-700 bg-ink-900 p-4 text-sm">
              <p className="mb-2 font-semibold text-emerald-300">Verification report</p>
              <ul className="space-y-1 text-ink-300">
                {Object.entries(report.found).map(([term, count]) => (
                  <li key={term}>
                    <span className="font-mono">{term}</span>: {count} located and removed
                  </li>
                ))}
                <li>Pages modified: {report.pagesTouched}</li>
                <li>Text still present: {report.keptChars.toLocaleString()} characters</li>
                <li className="text-emerald-300">Re-extracted text contains none of the redacted terms.</li>
              </ul>
            </div>
          )}
        </>
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <Field label="Terms to redact (one per line; /regex/flags allowed)">
                <textarea
                  className={`${inputCls} h-28 font-mono text-sm`}
                  placeholder={'900101-14-5567\nAHMAD BIN ALI\n/\\d{6}-\\d{2}-\\d{4}/g'}
                  value={terms}
                  onChange={(e) => setTerms(e.target.value)}
                />
              </Field>
              <label className="flex items-center gap-2 text-sm text-ink-300">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[#4f8cff]"
                  checked={blackBoxes}
                  onChange={(e) => setBlackBoxes(e.target.checked)}
                />
                Draw a black box where content was removed
              </label>

              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
                <p className="mb-1 font-semibold">This is a real redaction, not a cover-up.</p>
                <p>
                  The characters are deleted from the PDF content stream, so copy/paste and text extraction
                  cannot recover them. After saving, the app re-extracts all text from the result and refuses
                  to hand you the file if any term survives.
                </p>
                <p className="mt-2">
                  Limits: text inside scanned images needs OCR first, and text drawn as vector outlines cannot
                  be matched. Keep the original as a backup until you have checked the output.
                </p>
              </div>

              {progress && <p className="animate-pulse-soft text-sm text-accent">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <ShieldAlert className="h-4 w-4" /> Redact and verify
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
