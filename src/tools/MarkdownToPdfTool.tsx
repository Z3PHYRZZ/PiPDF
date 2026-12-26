import { useState } from 'react'
import { FileText } from 'lucide-react'
import { Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { markdownToPdf, parseMarkdown } from '../lib/markdownToPdf'

const SAMPLE = `# Title

Some paragraph text with **bold** and _italic_ words that wraps across the page.

## Section

- First item
- Second item

1. Numbered one
2. Numbered two

> A quoted line

| Name | Age |
| ---- | ---: |
| Ana  |   3 |

A [link](https://example.com) stays clickable.

\`\`\`
code block line
\`\`\`
`

export default function MarkdownToPdfTool() {
  const [text, setText] = useState('')
  const [name, setName] = useState('document')
  const [pageSize, setPageSize] = useState<'a4' | 'letter'>('a4')
  const [fontSize, setFontSize] = useState('11')
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!text.trim()) throw new Error('Paste or type some Markdown first.')
      const size = Math.max(8, Math.min(18, Number(fontSize) || 11))
      const out = await markdownToPdf(text, { pageSize, margin: 56, fontSize: size })
      const blocks = parseMarkdown(text).length
      const notes = [`${blocks} blocks → ${out.pageCount} page(s).`]
      if (out.linkCount) notes.push(`${out.linkCount} clickable link(s).`)
      if (out.tableCount) notes.push(`${out.tableCount} table(s) rendered.`)
      if (out.imagesOmitted) {
        notes.push(`${out.imagesOmitted} image(s) shown as labelled placeholders — images are not fetched or embedded.`)
      }
      if (out.replacedChars) {
        notes.push(
          `${out.replacedChars} character(s) the PDF font cannot render (${out.replacedSamples.join(' ')}) were substituted — CJK/emoji need a Unicode font this tool does not embed yet.`,
        )
      }
      return {
        filename: `${(name || 'document').replace(/[^a-z0-9-_]/gi, '-')}.pdf`,
        bytes: out.bytes,
        note: notes.join(' '),
      }
    })

  return (
    <ToolLayout
      title="Markdown to PDF"
      description="Turn Markdown into a clean PDF: headings, bold/italic, links, tables, lists, code, quotes."
    >
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <Field label="Markdown">
            <textarea
              className={`${inputCls} h-64 font-mono text-sm`}
              placeholder={SAMPLE}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <span className="block text-xs font-normal normal-case tracking-normal text-slate">
              Headings, emphasis, links, tables, task lists and code render as formatted.
              Images become labelled placeholders (never fetched). Latin-script text renders
              fully; CJK, emoji and similar characters are substituted and reported.
            </span>
          </Field>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="File name">
              <input
                className={`${inputCls} w-48`}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Page size">
              <Segmented
                value={pageSize}
                onChange={setPageSize}
                options={[
                  { value: 'a4', label: 'A4' },
                  { value: 'letter', label: 'Letter' },
                ]}
              />
            </Field>
            <Field label="Font size">
              <input
                type="number"
                min={8}
                max={18}
                className={`${inputCls} w-20`}
                value={fontSize}
                onChange={(e) => setFontSize(e.target.value)}
                onBlur={() => setFontSize(String(Math.max(8, Math.min(18, Number(fontSize) || 11))))}
              />
            </Field>
          </div>
          <Button variant="ghost" onClick={() => setText(SAMPLE)}>
            Load sample
          </Button>
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running}>
            <FileText className="h-4 w-4" /> Create PDF
          </Button>
        </div>
      )}
    </ToolLayout>
  )
}
