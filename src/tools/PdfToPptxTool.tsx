import { useState } from 'react'
import { Presentation, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { bodyFontSize, extractPdfText, isHeading, toParagraphs } from '../lib/textExtract'
import { loadPdfJs, readBytes, renderPageToBlob } from '../lib/pdf'

type Layout = 'image' | 'text' | 'split'

export default function PdfToPptxTool() {
  const [file, setFile] = useState<File | null>(null)
  const [layout, setLayout] = useState<Layout>('image')
  const [perSlide, setPerSlide] = useState(1)
  const { running, progress, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async (setProgress) => {
      if (!file) throw new Error('Choose a PDF first.')
      const PptxGenJS = (await import('pptxgenjs')).default
      const pptx = new PptxGenJS()
      const ext = file.name.replace(/\.pdf$/i, '') || 'slides'
      const bytes = await readBytes(file)
      const pdf = await loadPdfJs(bytes)
      const first = await pdf.getPage(1)
      const firstVp = first.getViewport({ scale: 1 })
      const landscape = firstVp.width > firstVp.height
      const slideW = 13.333
      const slideH = 7.5
      pptx.defineLayout({ name: 'PIPDF_L', width: slideW, height: slideH })
      pptx.defineLayout({ name: 'PIPDF_P', width: slideH, height: slideW })
      pptx.layout = landscape ? 'PIPDF_L' : 'PIPDF_P'

      const W = landscape ? slideW : slideH
      const H = landscape ? slideH : slideW

      let textExcerpted = false
      if (layout === 'image' || layout === 'split') {
        // 'split' reserves a text column on the right; images share the rest.
        const textColW = layout === 'split' ? W * 0.45 : 0
        const imgAreaW = W - 0.6 - textColW
        const cols = perSlide === 1 ? 1 : 2
        const rows = perSlide <= 2 ? 1 : 2

        const cellW = imgAreaW / cols
        const cellH = (H - 0.6) / rows

        for (let start = 1; start <= pdf.numPages; start += perSlide) {
          setProgress(`Rendering pages ${start}-${Math.min(start + perSlide - 1, pdf.numPages)}...`)
          const slide = pptx.addSlide()
          for (let k = 0; k < perSlide; k++) {
            const pageNum = start + k
            if (pageNum > pdf.numPages) break
            const blob = await renderPageToBlob(pdf, pageNum, 2, 'image/png')
            const dataUrl = await new Promise<string>((resolve) => {
              const reader = new FileReader()
              reader.onload = () => resolve(reader.result as string)
              reader.readAsDataURL(blob)
            })
            const vp = (await pdf.getPage(pageNum)).getViewport({ scale: 1 })
            const ratio = vp.width / vp.height
            let w = cellW
            let h = w / ratio
            if (h > cellH) {
              h = cellH
              w = h * ratio
            }
            const col = k % cols
            const row = Math.floor(k / cols)
            slide.addImage({
              data: dataUrl,
              x: 0.3 + col * cellW + (cellW - w) / 2,
              y: 0.3 + row * cellH + (cellH - h) / 2,
              w,
              h,
            })
          }
          if (layout === 'split') {
            // Every page in the group contributes text, in order. Give each
            // page an equal slice of the column so a long first page cannot
            // crowd out later pages entirely; the total is capped and the
            // slide says when text was cut.
            const perPage = Math.floor(1800 / Math.max(1, perSlide))
            const texts: string[] = []
            for (let k = 0; k < perSlide && start + k <= pdf.numPages; k++) {
              const pageText = await pdf.getPage(start + k)
              const content = await pageText.getTextContent()
              const t = (content.items as { str?: string }[])
                .map((i) => i.str ?? '')
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim()
              if (t) texts.push(t.slice(0, perPage))
            }
            let text = texts.join('\n\n')
            const capped = text.length > 1800
            if (capped) text = text.slice(0, 1800) + '\n… (excerpt)'
            if (capped) textExcerpted = true
            if (text) {
              slide.addText(text, {
                x: 0.3 + imgAreaW + 0.15,
                y: 0.4,
                w: textColW - 0.15,
                h: H - 0.8,
                fontSize: 11,
                valign: 'top',
                color: '333333',
              })
            }
          }
        }
      } else {
        // Text layout: one slide per PDF page, headings become slide titles.
        setProgress('Extracting text...')
        const text = await extractPdfText(file)
        const body = bodyFontSize(text)
        for (const page of text.pages) {
          const slide = pptx.addSlide()
          const paragraphs = toParagraphs(page.lines, body)
          const titleCandidates = paragraphs.filter((p) => isHeading({ ...page.lines[0], text: p[0] ?? '' }, body))
          let title = titleCandidates[0]?.[0] ?? `Page ${page.page}`
          if (title.length > 90) title = title.slice(0, 90) + '…'
          slide.addText(title, { x: 0.5, y: 0.35, w: W - 1, h: 0.9, fontSize: 26, bold: true, color: '1A1A1A' })
          const bodyParagraphs = paragraphs.filter((p) => (p[0] ?? '') !== title)
          const bodyText = bodyParagraphs
            .map((p) => p.join(' '))
            .filter(Boolean)
            .join('\n\n')
            .slice(0, 1600)
          if (bodyText) {
            slide.addText(bodyText, {
              x: 0.5,
              y: 1.35,
              w: W - 1,
              h: H - 1.85,
              fontSize: 13,
              valign: 'top',
              color: '333333',
            })
          } else if (!page.lines.length) {
            slide.addText('(this page had no extractable text, try the Page images layout)', {
              x: 0.5,
              y: 1.35,
              w: W - 1,
              h: H - 1.85,
              fontSize: 13,
              italic: true,
              color: '888888',
            })
          }
        }
      }

      setProgress('Writing presentation...')
      const blob = (await pptx.write({ outputType: 'blob' })) as Blob
      return {
        filename: `${ext}.pptx`,
        bytes: null,
        blob,
        note: `${pdf.numPages} PDF pages → ${layout === 'image' ? Math.ceil(pdf.numPages / perSlide) : pdf.numPages} slides.${textExcerpted ? ' (text excerpted)' : ''}`,
      }
    })

  return (
    <ToolLayout
      title="PDF to PowerPoint"
      description="Turn a PDF into a .pptx presentation, one page per slide."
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
              <Field label="Layout">
                <Segmented
                  value={layout}
                  onChange={setLayout}
                  options={[
                    { value: 'image', label: 'Page images' },
                    { value: 'split', label: 'Image + text' },
                    { value: 'text', label: 'Editable text' },
                  ]}
                />
              </Field>
              <p className="text-sm text-slate">
                <strong className="text-charcoal">Page images</strong> keeps the look exactly: each page is a
                picture. <strong className="mx-1 text-charcoal">Image + text</strong> adds the page text beside
                the picture. <strong className="mx-1 text-charcoal">Editable text</strong> rebuilds slides from
                the text layer, so you can edit them in PowerPoint.
              </p>
              {layout !== 'text' && (
                <Field label="PDF pages per slide">
                  <Segmented
                    value={String(perSlide)}
                    onChange={(v) => setPerSlide(Number(v))}
                    options={[
                      { value: '1', label: '1' },
                      { value: '2', label: '2' },
                      { value: '4', label: '4' },
                    ]}
                  />
                </Field>
              )}
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <Presentation className="h-4 w-4" /> Convert to PowerPoint
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
