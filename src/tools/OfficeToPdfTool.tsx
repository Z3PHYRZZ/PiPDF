import { useState } from 'react'
import { Button, Dropzone, ErrorNote, Field, FileChips, Segmented } from '../components/ui'
import { ResultCard, ToolLayout, useToolRun } from '../components/ToolShell'
import { MAX_OFFICE_BYTES, OFFICE_ACCEPT, aggregateWarnings, convertOfficeBytes, mergePdfs } from '../lib/office/convert'
import { failureNote, runBatch } from '../lib/batch'
import { zipEntries } from '../lib/zip'

export default function OfficeToPdfTool() {
  const [files, setFiles] = useState<File[]>([])
  const [mode, setMode] = useState<'single' | 'separate'>('single')
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!files.length) throw new Error('Choose at least one Word, Excel, PowerPoint, RTF or OpenDocument file.')
      // Per-file conversion (H7): one corrupt file must not discard the
      // files that already converted. Successes are offered; failures are
      // named in the result note.
      const { successes, failures } = await runBatch(
        files,
        (f) => f.name,
        async (file) => {
          if (file.size > MAX_OFFICE_BYTES) throw new Error('larger than 100 MB and was refused')
          // Kind is sniffed from the package contents, so renamed and
          // macro-enabled (.docm/.xlsm/.pptm) files convert as what
          // they are instead of failing on the extension.
          const out = await convertOfficeBytes(new Uint8Array(await file.arrayBuffer()), file.name)
          const base = file.name.trim().replace(/\.[^.]+$/, '').trim()
          return { name: base || 'document', ...out }
        },
        (i, total, file) => setProgress(`Converting ${i + 1} of ${total}: ${file.name}`),
      )
      const converted = successes.map((s) => s.value)
      if (!converted.length) {
        throw new Error(`No files could be converted. ${failureNote(failures)}`)
      }
      const failedNote = failures.length ? ` · ${failureNote(failures)}` : ''

      const totalPages = converted.reduce((sum, c) => sum + c.pages, 0)
      // Hidden/deleted content (hidden rows, columns, sheets, slides
      // and shapes, hidden or tracked-deleted text, comments) is kept
      // out of the PDF; say so instead of silently changing the file.
      const totalExcluded = converted.reduce((sum, c) => sum + c.excludedHidden, 0)
      const excludedNote = totalExcluded
        ? ` · ${totalExcluded} hidden/deleted item${totalExcluded === 1 ? '' : 's'} excluded`
        : ''
      // Anything the converter could not reproduce (dropped images,
      // uncalculated formulas, collapsed empty bands, …) is named in
      // the result instead of passing as a clean conversion.
      const allWarnings = aggregateWarnings(converted.flatMap((c) => c.warnings))
      const warningNote = allWarnings.length ? ` · ⚠ ${allWarnings.join('; ')}` : ''

      if (mode === 'single') {
        if (converted.length === 1) {
          return {
            filename: `${converted[0].name}.pdf`,
            bytes: converted[0].bytes,
            note: `${converted[0].pages} page${converted[0].pages === 1 ? '' : 's'}${excludedNote}${warningNote}${failedNote}`,
          }
        }
        setProgress('Combining PDFs…')
        const merged = await mergePdfs(converted.map((c) => c.bytes), converted.map((c) => c.name))
        return {
          filename: 'office-files.pdf',
          bytes: merged.bytes,
          note: `${converted.length} files → ${merged.pages} page${merged.pages === 1 ? '' : 's'}${excludedNote}${warningNote}${failedNote}`,
        }
      }

      setProgress('Packing ZIP…')
      const blob = await zipEntries(
        converted.map((c) => ({ name: `${c.name || 'document'}.pdf`, data: c.bytes })),
      )
      return {
        filename: 'office-files.zip',
        bytes: null,
        blob,
        note: `${converted.length} PDFs · ${totalPages} page${totalPages === 1 ? '' : 's'} total${excludedNote}${warningNote}${failedNote}`,
      }
    })

  return (
    <ToolLayout
      title="Office to PDF"
      description="Turn Word, Excel, PowerPoint, RTF and OpenDocument files into PDF — several at once, all in your browser."
    >
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <Dropzone
            accept={OFFICE_ACCEPT}
            multiple
            onFiles={(f) => setFiles((prev) => [...prev, ...f])}
            hint="Word, PowerPoint, Excel, RTF or OpenDocument (.docx/.pptx/.xlsx/.rtf/.odt/.odp, plus legacy .ppt/.ptt) — drop several to batch them"
          />
          <FileChips
            files={files}
            onRemove={(i) => setFiles(files.filter((_, j) => j !== i))}
            onClear={() => setFiles([])}
            onReorder={setFiles}
          />
          <Field label="Output">
            <Segmented
              value={mode}
              onChange={setMode}
              options={[
                { value: 'single', label: 'One combined PDF' },
                { value: 'separate', label: 'Separate PDFs (ZIP)' },
              ]}
            />
          </Field>
          {running && progress && <p className="text-sm text-slate">{progress}</p>}
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running} disabled={!files.length}>
            Convert {files.length || ''} file{files.length === 1 ? '' : 's'} to PDF
          </Button>
          <p className="text-xs text-slate">
            Use One combined PDF to keep the drop order. Complex Office layouts are rebuilt from the file
            contents and may look simpler than in Word or PowerPoint.
          </p>
        </div>
      )}
    </ToolLayout>
  )
}
