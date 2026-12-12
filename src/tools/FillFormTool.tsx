import { useState } from 'react'
import { FileText, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfLib, downloadBytes } from '../lib/pdf'

type FieldInfo = {
  name: string
  type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'optionlist' | 'unknown'
  value: string
  options: string[]
  checked: boolean
}

/** Forms are read and written on the main thread: pdf-lib field objects are
 *  not transferable, and a typical form has tens of fields, not thousands. */
async function readFields(bytes: ArrayBuffer): Promise<FieldInfo[]> {
  const doc = await loadPdfLib(bytes)
  const form = doc.getForm()
  const out: FieldInfo[] = []
  for (const field of form.getFields()) {
    const name = field.getName()
    try {
      switch (field.constructor.name) {
        case 'PDFTextField': {
          const f = field as import('pdf-lib').PDFTextField
          out.push({ name, type: 'text', value: f.getText() ?? '', options: [], checked: false })
          break
        }
        case 'PDFCheckBox': {
          const f = field as import('pdf-lib').PDFCheckBox
          out.push({ name, type: 'checkbox', value: '', options: [], checked: f.isChecked() })
          break
        }
        case 'PDFRadioGroup': {
          const f = field as import('pdf-lib').PDFRadioGroup
          out.push({ name, type: 'radio', value: f.getSelected() ?? '', options: f.getOptions(), checked: false })
          break
        }
        case 'PDFDropdown': {
          const f = field as import('pdf-lib').PDFDropdown
          out.push({ name, type: 'dropdown', value: f.getSelected()[0] ?? '', options: f.getOptions(), checked: false })
          break
        }
        case 'PDFOptionList': {
          const f = field as import('pdf-lib').PDFOptionList
          out.push({ name, type: 'optionlist', value: f.getSelected()[0] ?? '', options: f.getOptions(), checked: false })
          break
        }
        default:
          out.push({ name, type: 'unknown', value: '', options: [], checked: false })
      }
    } catch {
      out.push({ name, type: 'unknown', value: '', options: [], checked: false })
    }
  }
  return out
}

export default function FillFormTool() {
  const [file, setFile] = useState<File | null>(null)
  const [fields, setFields] = useState<FieldInfo[]>([])
  const [loadingFields, setLoadingFields] = useState(false)
  const [flattenAfter, setFlattenAfter] = useState(true)
  const { running, error, result, run, reset, setError } = useToolRun()

  const pickFile = async (f: File) => {
    setFile(f)
    setLoadingFields(true)
    try {
      const bytes = await readBytes(f)
      const found = await readFields(bytes)
      setFields(found)
      if (!found.length) setError('This PDF has no fillable form fields. Use "Create PDF Form" instead.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingFields(false)
    }
  }

  const update = (name: string, patch: Partial<FieldInfo>) =>
    setFields((prev) => prev.map((f) => (f.name === name ? { ...f, ...patch } : f)))

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      const doc = await loadPdfLib(await readBytes(file))
      const form = doc.getForm()
      for (const info of fields) {
        const field = form.getFieldMaybe(info.name)
        if (!field) continue
        try {
          switch (info.type) {
            case 'text':
              ;(field as import('pdf-lib').PDFTextField).setText(info.value || undefined)
              break
            case 'checkbox':
              if (info.checked) (field as import('pdf-lib').PDFCheckBox).check()
              else (field as import('pdf-lib').PDFCheckBox).uncheck()
              break
            case 'radio':
              if (info.value) (field as import('pdf-lib').PDFRadioGroup).select(info.value)
              break
            case 'dropdown':
              if (info.value) (field as import('pdf-lib').PDFDropdown).select(info.value)
              break
            case 'optionlist':
              if (info.value) (field as import('pdf-lib').PDFOptionList).select(info.value)
              break
          }
        } catch {
          // A single bad field must not abort the whole fill.
        }
      }
      if (flattenAfter) form.flatten()
      const out = await doc.save()
      return {
        filename: 'filled-form.pdf',
        bytes: out,
        note: `${fields.length} fields processed${flattenAfter ? ', flattened' : ''}.`,
      }
    })

  return (
    <ToolLayout title="Fill PDF Form" description="Fill existing form fields, then optionally flatten them.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => pickFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {loadingFields && (
                <p className="flex items-center gap-2 text-sm text-ink-400">
                  <FileText className="h-4 w-4" /> Reading form fields...
                </p>
              )}
              {!loadingFields && fields.length > 0 && (
                <div className="space-y-3">
                  {fields.map((f) => (
                    <div key={f.name} className="rounded-xl border border-ink-700 bg-ink-900 p-3">
                      <p className="mb-2 truncate text-xs font-medium uppercase tracking-wide text-ink-400">
                        {f.name}
                      </p>
                      {f.type === 'text' && (
                        <input className={inputCls} value={f.value} onChange={(e) => update(f.name, { value: e.target.value })} />
                      )}
                      {f.type === 'checkbox' && (
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[#4f8cff]"
                            checked={f.checked}
                            onChange={(e) => update(f.name, { checked: e.target.checked })}
                          />
                          Checked
                        </label>
                      )}
                      {(f.type === 'radio' || f.type === 'dropdown' || f.type === 'optionlist') && (
                        <select
                          className={inputCls}
                          value={f.value}
                          onChange={(e) => update(f.name, { value: e.target.value })}
                        >
                          <option value="">—</option>
                          {f.options.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      )}
                      {f.type === 'unknown' && <p className="text-sm text-ink-400">Unsupported field type</p>}
                    </div>
                  ))}
                  <label className="flex items-center gap-2 text-sm text-ink-300">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#4f8cff]"
                      checked={flattenAfter}
                      onChange={(e) => setFlattenAfter(e.target.checked)}
                    />
                    Flatten after filling (fields become permanent)
                  </label>
                </div>
              )}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!fields.length}>
                <Download className="h-4 w-4" /> Save filled PDF
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
