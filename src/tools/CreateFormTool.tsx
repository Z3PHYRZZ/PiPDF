import { useEffect, useState } from 'react'
import { Plus, Trash2, FileText, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Select, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfLib, loadPdfJs, renderPageToCanvas } from '../lib/pdf'

type NewField = {
  name: string
  type: 'text' | 'checkbox' | 'radio' | 'dropdown'
  page: number
  x: number // fraction of page width
  y: number // fraction from bottom
  w: number
  h: number
  options: string
}

const BLANK: Omit<NewField, 'name' | 'page'> = {
  type: 'text',
  x: 0.15,
  y: 0.2,
  w: 0.4,
  h: 0.03,
  options: '',
}

export default function CreateFormTool() {
  const [file, setFile] = useState<File | null>(null)
  const [fields, setFields] = useState<NewField[]>([])
  const [preview, setPreview] = useState('')
  const [page, setPage] = useState(1)
  const [numPages, setNumPages] = useState(1)
  const { running, error, result, run, reset, setError } = useToolRun()

  useEffect(() => {
    if (!file) return
    let cancelled = false
    ;(async () => {
      try {
        const bytes = await readBytes(file)
        const doc = await loadPdfJs(bytes)
        setNumPages(doc.numPages)
        const canvas = await renderPageToCanvas(doc, Math.min(page, doc.numPages), 1)
        if (!cancelled) setPreview(canvas.toDataURL('image/jpeg', 0.85))
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [file, page, setError])

  const addField = () =>
    setFields((prev) => [
      ...prev,
      { ...BLANK, name: `field_${prev.length + 1}`, page },
    ])

  const update = (i: number, patch: Partial<NewField>) =>
    setFields((prev) => prev.map((f, j) => (j === i ? { ...f, ...patch } : f)))

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (!fields.length) throw new Error('Add at least one field.')
      const doc = await loadPdfLib(await readBytes(file))
      const form = doc.getForm()
      const pages = doc.getPages()
      for (const f of fields) {
        const pageObj = pages[f.page - 1]
        if (!pageObj) continue
        const { width, height } = pageObj.getSize()
        const x = f.x * width
        const y = f.y * height
        const w = Math.max(0.02, f.w) * width
        const h = Math.max(0.012, f.h) * height
        try {
          switch (f.type) {
            case 'text':
              form.createTextField(f.name).addToPage(pageObj, { x, y, width: w, height: h })
              break
            case 'checkbox':
              form.createCheckBox(f.name).addToPage(pageObj, { x, y, width: h, height: h })
              break
            case 'radio': {
              const group = form.createRadioGroup(f.name)
              group.addOptionToPage(f.options.split(',')[0]?.trim() || 'Option 1', pageObj, {
                x,
                y,
                width: h,
                height: h,
              })
              break
            }
            case 'dropdown': {
              const list = form.createDropdown(f.name)
              list.addOptions(
                f.options
                  .split(',')
                  .map((o) => o.trim())
                  .filter(Boolean),
              )
              list.addToPage(pageObj, { x, y, width: w, height: h })
              break
            }
          }
        } catch (e) {
          throw new Error(`Field "${f.name}": ${(e as Error).message}`)
        }
      }
      const out = await doc.save()
      return { filename: 'form-created.pdf', bytes: out, note: `${fields.length} fields added.` }
    })

  return (
    <ToolLayout title="Create PDF Form" description="Add text fields, checkboxes, radios and dropdowns to a PDF.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
                <div>
                  {preview && (
                    <div className="overflow-hidden rounded-xl border border-ink-700">
                      <img src={preview} alt={`Page ${page}`} className="w-full" />
                    </div>
                  )}
                </div>
                <div className="space-y-3">
                  <Field label={`Page (1-${numPages})`}>
                    <input
                      type="number"
                      min={1}
                      max={numPages}
                      className={inputCls}
                      value={page}
                      onChange={(e) =>
                        setPage(Math.max(1, Math.min(numPages, Number(e.target.value) || 1)))
                      }
                    />
                  </Field>
                  <p className="text-xs text-ink-400">
                    Position is set as a fraction of page width/height, measured from the bottom-left.
                    Typical text field: x 0.15, y 0.20, w 0.40, h 0.03.
                  </p>
                  <Button variant="ghost" onClick={addField}>
                    <Plus className="h-4 w-4" /> Add field
                  </Button>
                </div>
              </div>

              <div className="space-y-3">
                {fields.map((f, i) => (
                  <div key={i} className="rounded-xl border border-ink-700 bg-ink-900 p-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Field label="Name">
                        <input className={inputCls} value={f.name} onChange={(e) => update(i, { name: e.target.value })} />
                      </Field>
                      <Field label="Type">
                        <Select value={f.type} onChange={(e) => update(i, { type: e.target.value as NewField['type'] })}>
                          <option value="text">Text</option>
                          <option value="checkbox">Checkbox</option>
                          <option value="radio">Radio</option>
                          <option value="dropdown">Dropdown</option>
                        </Select>
                      </Field>
                      <Field label="Page">
                        <input
                          type="number"
                          min={1}
                          max={numPages}
                          className={inputCls}
                          value={f.page}
                          onChange={(e) => update(i, { page: Math.max(1, Number(e.target.value) || 1) })}
                        />
                      </Field>
                      {(f.type === 'radio' || f.type === 'dropdown') && (
                        <Field label="Options (comma separated)">
                          <input className={inputCls} value={f.options} onChange={(e) => update(i, { options: e.target.value })} />
                        </Field>
                      )}
                    </div>
                    <div className="mt-2 grid grid-cols-4 gap-2">
                      {(['x', 'y', 'w', 'h'] as const).map((k) => (
                        <Field key={k} label={k.toUpperCase()}>
                          <input
                            type="number"
                            step="0.01"
                            className={inputCls}
                            value={f[k]}
                            onChange={(e) => update(i, { [k]: Number(e.target.value) || 0 })}
                          />
                        </Field>
                      ))}
                    </div>
                    <button
                      className="mt-2 flex items-center gap-1 text-xs text-ink-400 hover:text-red-400"
                      onClick={() => setFields((prev) => prev.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Remove field
                    </button>
                  </div>
                ))}
              </div>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!fields.length}>
                <Download className="h-4 w-4" /> Save PDF with form
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
