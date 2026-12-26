import { useState } from 'react'
import JSZip from 'jszip'
import { Button, Dropzone, ErrorNote, Field, FileChips, Segmented } from '../components/ui'
import { ResultCard, ToolLayout, useToolRun } from '../components/ToolShell'
import { OFFICE_ACCEPT, convertOffice, mergePdfs, officeKind } from '../lib/office/convert'

export default function OfficeToPdfTool() {
  const [files, setFiles] = useState<File[]>([])
  const [mode, setMode] = useState<'single' | 'separate'>('single')
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!files.length) throw new Error('Choose at least one Word, Excel or PowerPoint file.')
      const converted: { name: string; bytes: Uint8Array; pages: number }[] = []

      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        const kind = officeKind(file.name)
        if (!kind) throw new Error(`${file.name}: only .docx, .pptx and .xlsx files are supported.`)
        setProgress(`Converting ${i + 1} of ${files.length}: ${file.name}`)
        try {
          const out = await convertOffice(kind, new Uint8Array(await file.arrayBuffer()))
          converted.push({ name: file.name.replace(/\.[^.]+$/, ''), ...out })
        } catch (e) {
          throw new Error(`${file.name}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }

      const totalPages = converted.reduce((sum, c) => sum + c.pages, 0)

      if (mode === 'single') {
        if (converted.length === 1) {
          return {
            filename: `${converted[0].name}.pdf`,
            bytes: converted[0].bytes,
            note: `${converted[0].pages} page${converted[0].pages === 1 ? '' : 's'}`,
          }
        }
        setProgress('Combining PDFs…')
        const merged = await mergePdfs(converted.map((c) => c.bytes))
        return {
          filename: 'office-files.pdf',
          bytes: merged.bytes,
          note: `${converted.length} files → ${merged.pages} page${merged.pages === 1 ? '' : 's'}`,
        }
      }

      setProgress('Packing ZIP…')
      const zip = new JSZip()
      const used = new Set<string>()
      for (const c of converted) {
        const base = c.name || 'document'
        let name = `${base}.pdf`
        let n = 2
        while (used.has(name.toLowerCase())) name = `${base} (${n++}).pdf`
        used.add(name.toLowerCase())
        zip.file(name, c.bytes)
      }
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
      return {
        filename: 'office-files.zip',
        bytes: null,
        blob,
        note: `${converted.length} PDFs · ${totalPages} page${totalPages === 1 ? '' : 's'} total`,
      }
    })

  return (
    <ToolLayout
      title="Office to PDF"
      description="Turn Word, Excel and PowerPoint files into PDF — several at once, all in your browser."
    >
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <Dropzone
            accept={OFFICE_ACCEPT}
            multiple
            onFiles={(f) => setFiles((prev) => [...prev, ...f])}
            hint="DOCX, PPTX or XLSX — drop several to batch them"
          />
          <FileChips
            files={files}
            onRemove={(i) => setFiles(files.filter((_, j) => j !== i))}
            onClear={() => setFiles([])}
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
