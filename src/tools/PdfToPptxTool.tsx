import { useState } from 'react'
import { Presentation, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { bodyFontSize, extractPdfText, outputBaseName, toParagraphs } from '../lib/textExtract'
import { chooseSlideLayout, planSplitText, planTextSlide } from '../lib/pptxSlides'
import { loadPdfJs, readBytes, renderPageToBlob } from '../lib/pdf'

type Layout = 'image' | 'text' | 'split'

export default function PdfToPptxTool() {
  const [file, setFile] = useState<File | null>(null)
  const [layout, setLayout] = useState<Layout>('image')
  const [perSlide, setPerSlide] = useState(1)
  const { running, progress, error, result, run, reset, cancel } = useToolRun()

  const doRun = () =>
    run(async (setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      const PptxGenJS = (await import('pptxgenjs')).default
      const pptx = new PptxGenJS()
      const ext = outputBaseName(file.name, 'slides')
      const bytes = await readBytes(file)
      const pdf = await loadPdfJs(bytes)
      try {
      if (pdf.numPages > 1000) {
        throw new Error(
          `This PDF has ${pdf.numPages} pages. PDF-to-PowerPoint keeps every slide image in memory, so documents over 1000 pages are refused rather than crashing the tab: split it first.`,
        )
      }
      // Slide size from the majority of pages, not page 1 (audit M6).
      const pageSizes: { width: number; height: number }[] = []
      for (let p = 1; p <= pdf.numPages; p++) {
        const vp = (await pdf.getPage(p)).getViewport({ scale: 1 })
        pageSizes.push({ width: vp.width, height: vp.height })
      }
      const choice = chooseSlideLayout(pageSizes)
      pptx.defineLayout({ name: 'PIPDF', width: choice.width, height: choice.height })
      pptx.layout = 'PIPDF'
      const W = choice.width
      const H = choice.height

      let excerptedSlides = 0
      // Text modes share one extraction (which also excludes hidden text);
      // page-images mode does not need it.
      const extracted = layout === 'image' ? null : await extractPdfText(file, { onProgress: setProgress, signal })
      const extractedBody = extracted ? bodyFontSize(extracted) : 11
      if (layout === 'image' || layout === 'split') {
        // 'split' reserves a text column on the right; images share the rest.
        const textColW = layout === 'split' ? W * 0.45 : 0
        const imgAreaW = W - 0.6 - textColW
        const cols = perSlide === 1 ? 1 : 2
        const rows = perSlide <= 2 ? 1 : 2

        const cellW = imgAreaW / cols
        const cellH = (H - 0.6) / rows

        for (let start = 1; start <= pdf.numPages; start += perSlide) {
          if (signal.aborted) throw new Error('Cancelled.')
          setProgress(`Rendering pages ${start}-${Math.min(start + perSlide - 1, pdf.numPages)}...`)
          const slide = pptx.addSlide()
          for (let k = 0; k < perSlide; k++) {
            const pageNum = start + k
            if (pageNum > pdf.numPages) break
            // JPEG at 2.5x: sharper small text than 2x PNG, far smaller decks.
            const blob = await renderPageToBlob(pdf, pageNum, 2.5, 'image/jpeg', 0.85)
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
              altText: `PDF page ${pageNum}`, 
              x: 0.3 + col * cellW + (cellW - w) / 2,
              y: 0.3 + row * cellH + (cellH - h) / 2,
              w,
              h,
            })
          }
          if (layout === 'image') {
            slide.addNotes(
              Array.from({ length: perSlide }, (_, k) => start + k)
                .filter((n) => n <= pdf.numPages)
                .map((n) => `PDF page ${n}`)
                .join(', '),
            )
          }
          if (layout === 'split' && extracted) {
            // Every page in the group contributes text, in order. Give each
            // page an equal slice of the column so a long first page cannot
            // crowd out later pages entirely; cuts are marked with an
            // ellipsis and counted for the result note.
            const pageTexts: string[] = []
            for (let k = 0; k < perSlide && start + k <= pdf.numPages; k++) {
              const page = extracted.pages[start + k - 1]
              pageTexts.push(
                page
                  ? toParagraphs(page.lines, extractedBody)
                      .map((group) => group.join(' '))
                      .join('\n\n')
                  : '',
              )
            }
            const planned = planSplitText(pageTexts, perSlide)
            if (planned.truncated) excerptedSlides++
            // Full text in speaker notes: excerpting loses nothing silently.
            slide.addNotes(pageTexts.filter(Boolean).join('\n\n'))
            if (planned.text) {
              slide.addText(planned.text, {
                x: 0.3 + imgAreaW + 0.15,
                y: 0.4,
                w: textColW - 0.15,
                h: H - 0.8,
                fontSize: 11,
                valign: 'top',
                color: '333333',
                fit: 'shrink',
              })
            }
          }
        }
      } else {
        // Text layout: one slide per PDF page, headings become slide titles.
        setProgress('Extracting text...')
        for (const page of extracted!.pages) {
          if (signal.aborted) throw new Error('Cancelled.')
          const slide = pptx.addSlide()
          const planned = planTextSlide(page, extractedBody)
          if (planned.notes) slide.addNotes(planned.notes)
          if (planned.truncated) excerptedSlides++
          slide.addText(planned.title, {
            x: 0.5,
            y: 0.35,
            w: W - 1,
            h: 0.9,
            fontSize: 26,
            bold: true,
            color: '1A1A1A',
            fit: 'shrink',
          })
          if (planned.bodyText) {
            slide.addText(planned.bodyText, {
              x: 0.5,
              y: 1.35,
              w: W - 1,
              h: H - 1.85,
              fontSize: 13,
              valign: 'top',
              color: '333333',
              fit: 'shrink',
            })
          } else if (!planned.hasText) {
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
      const warnings: string[] = []
      if (choice.mixed) warnings.push('pages have mixed orientations; one slide size was used for the deck')
      if (extracted?.suspiciousChars) warnings.push(`${extracted.suspiciousChars} characters could not be decoded (broken font encoding)`)
      return {
        filename: `${ext}.pptx`,
        bytes: null,
        blob,
        note: `${pdf.numPages} PDF pages → ${layout === 'image' ? Math.ceil(pdf.numPages / perSlide) : layout === 'split' ? Math.ceil(pdf.numPages / perSlide) : pdf.numPages} slides.${excerptedSlides ? ` Text was excerpted (marked …) on ${excerptedSlides} slide${excerptedSlides === 1 ? '' : 's'} to fit; the full text is in the speaker notes.` : ''}${warnings.length ? ` Note: ${warnings.join('; ')}.` : ''}`,
      }
      } finally {
        await pdf.destroy().catch(() => {})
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
              <div className="flex gap-2">
                <Button onClick={doRun} loading={running}>
                  <Presentation className="h-4 w-4" /> Convert to PowerPoint
                </Button>
                {running && (
                  <Button variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
