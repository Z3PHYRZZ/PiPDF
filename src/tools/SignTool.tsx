import { useEffect, useRef, useState } from 'react'
import { Eraser, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented, ValidatedFileInput, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, loadPdfLib, renderPageToCanvas, embedImageBytes } from '../lib/pdf'
import { describeError } from '../lib/errors'

type Placement = { page: number; x: number; y: number; w: number }

export default function SignTool() {
  const [file, setFile] = useState<File | null>(null)
  const [page, setPage] = useState(1)
  const [numPages, setNumPages] = useState(1)
  const [preview, setPreview] = useState('')
  const [mode, setMode] = useState<'draw' | 'image'>('draw')
  const [placement, setPlacement] = useState<Placement | null>(null)
  const [widthPct, setWidthPct] = useState(0.3)
  const [signature, setSignature] = useState('')
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [typedName, setTypedName] = useState('')
  const padRef = useRef<HTMLCanvasElement>(null)
  const drawingRef = useRef(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const { running, error, result, run, reset, setError } = useToolRun()

  useEffect(() => {
    if (!file) return
    let cancelled = false
    ;(async () => {
      let doc: Awaited<ReturnType<typeof loadPdfJs>> | null = null
      try {
        const bytes = await readBytes(file)
        doc = await loadPdfJs(bytes)
        if (!cancelled) setNumPages(doc.numPages)
        const canvas = await renderPageToCanvas(doc, Math.min(page, doc.numPages), 1.2)
        if (!cancelled) setPreview(canvas.toDataURL('image/jpeg', 0.85))
      } catch (e) {
        if (!cancelled) setError(describeError(e))
      } finally {
        await doc?.destroy().catch(() => {})
      }
    })()
    return () => {
      cancelled = true
    }
  }, [file, page, setError])

  // Signature pad -----------------------------------------------------------
  const padPos = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const c = padRef.current!
    const r = c.getBoundingClientRect()
    return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height]
  }
  const padStart = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drawingRef.current = true
    const ctx = padRef.current!.getContext('2d')!
    ctx.beginPath()
    const [x, y] = padPos(e)
    ctx.moveTo(x, y)
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const padMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return
    const ctx = padRef.current!.getContext('2d')!
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.strokeStyle = '#111'
    const [x, y] = padPos(e)
    ctx.lineTo(x, y)
    ctx.stroke()
  }
  const padEnd = () => {
    if (!drawingRef.current) return
    drawingRef.current = false
    setSignature(padRef.current!.toDataURL('image/png'))
  }
  const clearPad = () => {
    const c = padRef.current!
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height)
    setSignature('')
  }
  const typeSignature = () => {
    const c = padRef.current!
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.fillStyle = '#111'
    ctx.font = 'italic 64px "Segoe Script", "Brush Script MT", cursive'
    ctx.textBaseline = 'middle'
    ctx.fillText(typedName || 'Signature', 20, c.height / 2)
    setSignature(c.toDataURL('image/png'))
  }

  const placeAt = (e: React.MouseEvent) => {
    const el = wrapRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPlacement({
      page,
      x: Math.min(0.98, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(0.98, Math.max(0, (e.clientY - r.top) / r.height)),
      w: widthPct,
    })
  }

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (!placement) throw new Error('Click on the page to place the signature.')
      let bytes: ArrayBuffer
      if (mode === 'draw') {
        if (!signature) throw new Error('Draw or type your signature first.')
        const res = await fetch(signature)
        bytes = await res.arrayBuffer()
      } else {
        if (!imageFile) throw new Error('Choose a signature image (PNG).')
        bytes = await readBytes(imageFile)
      }
      const doc = await loadPdfLib(await readBytes(file))
      const pg = doc.getPages()[placement.page - 1]
      if (!pg) throw new Error('Page not found.')
      const { width: W, height: H } = pg.getSize()
      const img = await embedImageBytes(doc, bytes, 'signature image')
      const w = placement.w * W
      const h = (img.height / img.width) * w
      pg.drawImage(img, {
        x: placement.x * W,
        y: (1 - placement.y) * H - h,
        width: w,
        height: h,
      })
      const out = await doc.save()
      return { filename: 'signed.pdf', bytes: out }
    })

  return (
    <ToolLayout title="Sign PDF" description="Draw or upload a signature and place it on a page.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => { setFile(null); setPreview(''); setPlacement(null); setPage(1); setNumPages(1) }} />
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'draw', label: 'Draw' },
                  { value: 'image', label: 'Upload image' },
                ]}
              />
              {mode === 'draw' ? (
                <div className="space-y-2">
                  <canvas
                    ref={padRef}
                    width={600}
                    height={180}
                    className="w-full max-w-lg touch-none rounded-xl border border-taupe bg-lifted"
                    onPointerDown={padStart}
                    onPointerMove={padMove}
                    onPointerUp={padEnd}
                    onPointerLeave={padEnd}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      className={`${inputCls} max-w-48`}
                      placeholder="Or type your name"
                      value={typedName}
                      onChange={(e) => setTypedName(e.target.value)}
                    />
                    <Button variant="ghost" onClick={typeSignature}>
                      Use typed name
                    </Button>
                    <Button variant="ghost" onClick={clearPad}>
                      <Eraser className="h-4 w-4" /> Clear
                    </Button>
                  </div>
                </div>
              ) : (
                <Field label="Signature image (PNG with transparency preferred)">
                  <ValidatedFileInput accept="image/png,image/jpeg" file={imageFile} onFile={setImageFile} />
                </Field>
              )}

              <div className="flex flex-wrap items-end gap-3">
                <Field label={`Page (1-${numPages})`}>
                  <input
                    type="number"
                    min={1}
                    max={numPages}
                    className={`${inputCls} w-24`}
                    value={page}
                    onChange={(e) => setPage(Math.max(1, Math.min(numPages, Number(e.target.value) || 1)))}
                  />
                </Field>
                <Field label={`Width (${(widthPct * 100).toFixed(0)}% of page)`}>
                  <input
                    type="range"
                    min={0.1}
                    max={0.8}
                    step={0.05}
                    value={widthPct}
                    onChange={(e) => setWidthPct(Number(e.target.value))}
                  />
                </Field>
              </div>

              {preview && (
                <div>
                  <p className="mb-2 text-xs text-slate">Click on the page where the signature should go.</p>
                  <div
                    ref={wrapRef}
                    onClick={placeAt}
                    className="relative mx-auto max-w-xl cursor-crosshair select-none overflow-hidden rounded-xl border border-taupe"
                  >
                    <img src={preview} alt={`Page ${page}`} className="block w-full" draggable={false} />
                    {placement && placement.page === page && (
                      <div
                        className="pointer-events-none absolute rounded border-2 border-dashed border-signal bg-lifted"
                        style={{
                          left: `${placement.x * 100}%`,
                          top: `${placement.y * 100}%`,
                          width: `${placement.w * 100}%`,
                          aspectRatio: '3 / 1',
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!placement}>
                <Download className="h-4 w-4" /> Sign and save
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
