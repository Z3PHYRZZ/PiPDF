import { useState } from 'react'
import { FileText } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { splitGroups } from '../lib/workerClient'
import { readBytes, parseRanges } from '../lib/pdf'
import { zipAndDownload } from '../lib/zip'
import { useThumbnails } from '../components/PageSelector'

export default function SplitTool() {
  const [file, setFile] = useState<File | null>(null)
  const [mode, setMode] = useState<'ranges' | 'every' | 'single'>('ranges')
  const [ranges, setRanges] = useState('')
  const [every, setEvery] = useState(2)
  const { numPages, error: thumbError } = useThumbnails(file)
  const { running, error, result, run, reset } = useToolRun()

  const groupsOf = (): number[][] => {
    if (mode === 'single') return Array.from({ length: numPages }, (_, i) => [i + 1])
    if (mode === 'every') {
      const out: number[][] = []
      for (let i = 1; i <= numPages; i += every) {
        out.push(Array.from({ length: Math.min(every, numPages - i + 1) }, (_, j) => i + j))
      }
      return out
    }
    const pages = parseRanges(ranges, numPages)
    if (!pages.length) return []
    const groups: number[][] = []
    let cur: number[] = [pages[0]]
    for (let i = 1; i < pages.length; i++) {
      if (pages[i] === pages[i - 1] + 1) cur.push(pages[i])
      else {
        groups.push(cur)
        cur = [pages[i]]
      }
    }
    groups.push(cur)
    return groups
  }

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      const groups = groupsOf()
      if (!groups.length) throw new Error('Enter a valid page range, e.g. 1-3,5.')
      setProgress('Splitting...')
      const bytes = await readBytes(file)
      const parts = await splitGroups(bytes, groups)
      if (parts.length === 1) {
        return { filename: 'split.pdf', bytes: parts[0] }
      }
      await zipAndDownload(
        parts.map((b, i) => ({ name: `part-${i + 1}.pdf`, data: b })),
        'split-parts.zip',
      )
      return {
        filename: 'split-parts.zip',
        bytes: null,
        note: `${parts.length} parts downloaded as a ZIP.`,
      }
    })

  return (
    <ToolLayout title="Split PDF" description="Split one PDF into several smaller PDFs.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <div className="space-y-5">
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {thumbError && <ErrorNote message={thumbError} />}
              {numPages > 0 && (
                <>
                  <p className="flex items-center gap-2 text-sm text-ink-400">
                    <FileText className="h-4 w-4" /> {numPages} pages
                  </p>
                  <Segmented
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'ranges', label: 'Ranges' },
                      { value: 'every', label: 'Every N pages' },
                      { value: 'single', label: 'Single pages' },
                    ]}
                  />
                  {mode === 'ranges' && (
                    <Field label="Ranges (e.g. 1-3, 5, 8-10)">
                      <input
                        className="w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm focus:border-accent focus:outline-none"
                        value={ranges}
                        onChange={(e) => setRanges(e.target.value)}
                        placeholder={`1-3, 5  (this file has ${numPages} pages)`}
                      />
                    </Field>
                  )}
                  {mode === 'every' && (
                    <Field label="Pages per part">
                      <input
                        type="number"
                        min={1}
                        max={numPages}
                        className="w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm focus:border-accent focus:outline-none"
                        value={every}
                        onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </Field>
                  )}
                  {error && <ErrorNote message={error} />}
                  <Button onClick={doRun} loading={running}>
                    Split into {mode === 'single' ? numPages : mode === 'every' ? Math.ceil(numPages / every) : groupsOf().length || '?'} parts
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
