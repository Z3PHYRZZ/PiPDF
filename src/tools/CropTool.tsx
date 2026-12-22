import { useEffect, useRef, useState } from 'react'
import { Crop } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { useThumbnails, PageSelector } from '../components/PageSelector'
import { runPdfTask } from '../lib/workerClient'
import { readBytes, loadPdfJs, renderPageToCanvas } from '../lib/pdf'

type Box = { x: number; y: number; w: number; h: number }

export default function CropTool() {
  const [file, setFile] = useState<File | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [box, setBox] = useState<Box>({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 })
  const [preview, setPreview] = useState('')
  const { thumbs, numPages, ready, error: thumbError } = useThumbnails(file)
  const { running, error, result, run, reset } = useToolRun()
  // Selections are per-file: clear them whenever the input file changes.
  useEffect(() => {
    setSelected(new Set())
  }, [file])
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ sx: number; sy: number } | null>(null)

  // Load first page preview
  useEffect(() => {
    if (!file) {
      setPreview('')
      return
    }
    let url = ''
    ;(async () => {
      const bytes = await readBytes(file)
      const doc = await loadPdfJs(bytes)
      const canvas = await renderPageToCanvas(doc, 1, 1)
      url = canvas.toDataURL('image/jpeg', 0.85)
      setPreview(url)
    })()
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [file])

  const pct = (e: React.MouseEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    }
  }

  const onMouseDown = (e: React.MouseEvent) => {
    const el = wrapRef.current
    if (!el) return
    const p = pct(e, el)
    dragRef.current = { sx: p.x, sy: p.y }
    setBox({ x: p.x, y: p.y, w: 0, h: 0 })
  }
  const onMouseMove = (e: React.MouseEvent) => {
    const drag = dragRef.current
    const el = wrapRef.current
    if (!drag || !el) return
    const p = pct(e, el)
    setBox({
      x: Math.min(drag.sx, p.x),
      y: Math.min(drag.sy, p.y),
      w: Math.abs(p.x - drag.sx),
      h: Math.abs(p.y - drag.sy),
    })
  }
  const onMouseUp = () => {
    dragRef.current = null
  }

  const toggle = (p: number) =>
    setSelected((s) => {
      const n = new Set(s)
      n.has(p) ? n.delete(p) : n.add(p)
      return n
    })

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (box.w < 0.05 || box.h < 0.05) throw new Error('Drag a crop box on the preview first.')
      const pages = selected.size ? [...selected] : Array.from({ length: numPages }, (_, i) => i + 1)
      const bytes = await readBytes(file)
      // The preview shows page 1 through pdf.js's viewport, which applies
      // the page's /Rotate. Send the viewport geometry so the worker can
      // map the box through the inverse transform per page.
      const doc = await loadPdfJs(bytes)
      const vp = (await doc.getPage(1)).getViewport({ scale: 1 })
      const out = await runPdfTask({
        type: 'crop',
        file: bytes,
        pages,
        box,
        viewport: { rotation: vp.rotation, width: vp.width, height: vp.height },
      })
      return { filename: 'cropped.pdf', bytes: out, note: `Crop applied to ${pages.length} pages.` }
    })

  return (
    <ToolLayout title="Crop PDF" description="Drag a box on the first page to set the crop area, then apply.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              {thumbError && <ErrorNote message={thumbError} />}
              {preview && (
                <div>
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate">
                    Drag to draw the crop box
                  </p>
                  <div
                    ref={wrapRef}
                    className="relative mx-auto max-w-md cursor-crosshair select-none overflow-hidden rounded-xl border border-taupe"
                    onMouseDown={onMouseDown}
                    onMouseMove={onMouseMove}
                    onMouseUp={onMouseUp}
                    onMouseLeave={onMouseUp}
                  >
                    <img src={preview} alt="Page 1 preview" className="block w-full" />
                    <div
                      className="pointer-events-none absolute border-2 border-signal bg-lifted"
                      style={{
                        left: `${box.x * 100}%`,
                        top: `${box.y * 100}%`,
                        width: `${box.w * 100}%`,
                        height: `${box.h * 100}%`,
                      }}
                    />
                  </div>
                </div>
              )}
              <PageSelector
                  numPages={numPages}
                thumbs={thumbs}
                selected={selected}
                onToggle={toggle}
                onToggleAll={(on) => setSelected(on ? new Set(Array.from({ length: numPages }, (_, i) => i + 1)) : new Set())}
                label="Pages to crop (empty = all)"
              />
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!ready}>
                <Crop className="h-4 w-4" /> Crop {selected.size || 'all'} pages
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
