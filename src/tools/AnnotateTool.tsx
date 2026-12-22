import { useEffect, useRef, useState } from 'react'
import { Highlighter, Underline as UnderlineIcon, PenLine, Type, Trash2, Download } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs, loadPdfLib, renderPageToCanvas } from '../lib/pdf'

type Shape =
  | { kind: 'rect'; page: number; x1: number; y1: number; x2: number; y2: number; color: string }
  | { kind: 'line'; page: number; x1: number; y1: number; x2: number; y2: number; color: string }
  | { kind: 'ink'; page: number; points: [number, number][]; color: string }
  | { kind: 'text'; page: number; x: number; y: number; value: string; size: number; color: string }

type Tool = 'highlight' | 'underline' | 'ink' | 'text'

export default function AnnotateTool() {
  const [file, setFile] = useState<File | null>(null)
  const [page, setPage] = useState(1)
  const [numPages, setNumPages] = useState(1)
  const [tool, setTool] = useState<Tool>('highlight')
  const [color, setColor] = useState('#ffd400')
  const [size, setSize] = useState(16)
  const [shapes, setShapes] = useState<Shape[]>([])
  // Annotations belong to one document: clear them when the file changes.
  // A pending text placement or an in-flight drag would otherwise land on
  // the replacement PDF.
  useEffect(() => {
    setShapes([])
    setPendingText(null)
    inkShapeRef.current = null
    inkRef.current = null
    dragRef.current = null
  }, [file])
  const [preview, setPreview] = useState('')
  const [textValue, setTextValue] = useState('Note')
  const [pendingText, setPendingText] = useState<{ x: number; y: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ x1: number; y1: number } | null>(null)
  const inkRef = useRef<[number, number][] | null>(null)
  const inkShapeRef = useRef<number | null>(null)
  const { running, error, result, run, reset, setError } = useToolRun()

  useEffect(() => {
    if (!file) return
    let cancelled = false
    ;(async () => {
      try {
        const bytes = await readBytes(file)
        const doc = await loadPdfJs(bytes)
        setNumPages(doc.numPages)
        const canvas = await renderPageToCanvas(doc, Math.min(page, doc.numPages), 1.2)
        if (!cancelled) setPreview(canvas.toDataURL('image/jpeg', 0.85))
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [file, page, setError])

  const rel = (e: React.MouseEvent): [number, number] => {
    const el = wrapRef.current!
    const r = el.getBoundingClientRect()
    // x is fraction of width; y is fraction from top (flip when drawing)
    return [
      Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    ]
  }

  const onDown = (e: React.MouseEvent) => {
    if (!file) return
    const [x, y] = rel(e)
    if (tool === 'text') {
      setPendingText({ x, y })
      return
    }
    if (tool === 'ink') {
      inkRef.current = [[x, y]]
      // This gesture owns a fresh stroke; remember its shape index so later
      // gestures never overwrite it.
      setShapes((prev) => {
        inkShapeRef.current = prev.length
        return [...prev, { kind: 'ink', page, points: [[x, y]], color }]
      })
      return
    }
    dragRef.current = { x1: x, y1: y }
  }

  const onMove = (e: React.MouseEvent) => {
    if (inkRef.current) {
      inkRef.current.push(rel(e))
      const idx = inkShapeRef.current
      setShapes((prev) => {
        if (idx == null || !prev[idx] || prev[idx].kind !== 'ink') return prev
        const next = [...prev]
        next[idx] = { ...prev[idx], kind: 'ink', page, points: [...inkRef.current!], color } as (typeof prev)[number]
        return next
      })
    }
  }

  const onUp = (e: React.MouseEvent) => {
    if (inkRef.current) {
      inkRef.current = null
      inkShapeRef.current = null
      return
    }
    if (!dragRef.current) return
    const [x2, y2] = rel(e)
    const { x1, y1 } = dragRef.current
    dragRef.current = null
    if (Math.abs(x2 - x1) < 0.005 || Math.abs(y2 - y1) < 0.005) return
    setShapes((prev) => [
      ...prev,
      tool === 'underline'
        ? { kind: 'line', page, x1, y1: y2, x2, y2, color }
        : { kind: 'rect', page, x1, y1, x2, y2, color },
    ])
  }

  const commitText = () => {
    if (!pendingText) return
    setShapes((prev) => [
      ...prev,
      { kind: 'text', page, x: pendingText.x, y: pendingText.y, value: textValue, size, color },
    ])
    setPendingText(null)
  }

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (!shapes.length) throw new Error('Add at least one annotation.')
      const doc = await loadPdfLib(await readBytes(file))
      const pages = doc.getPages()
      const toRgb = (hex: string) => {
        const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i)
        return m
          ? { r: parseInt(m[1], 16) / 255, g: parseInt(m[2], 16) / 255, b: parseInt(m[3], 16) / 255 }
          : { r: 1, g: 0, b: 0 }
      }
      for (const s of shapes) {
        const pg = pages[s.page - 1]
        if (!pg) continue
        const { width: W, height: H } = pg.getSize()
        const c = toRgb(s.color)
        if (s.kind === 'rect') {
          pg.drawRectangle({
            x: Math.min(s.x1, s.x2) * W,
            y: (1 - Math.max(s.y1, s.y2)) * H,
            width: Math.abs(s.x2 - s.x1) * W,
            height: Math.abs(s.y2 - s.y1) * H,
            color: { type: 'RGB', red: c.r, green: c.g, blue: c.b } as never,
            opacity: 0.35,
          })
        } else if (s.kind === 'line') {
          const y = (1 - s.y2) * H
          pg.drawLine({
            start: { x: s.x1 * W, y },
            end: { x: s.x2 * W, y },
            thickness: 1.5,
            color: { type: 'RGB', red: c.r, green: c.g, blue: c.b } as never,
          })
        } else if (s.kind === 'ink') {
          for (let i = 1; i < s.points.length; i++) {
            const [ax, ay] = s.points[i - 1]
            const [bx, by] = s.points[i]
            pg.drawLine({
              start: { x: ax * W, y: (1 - ay) * H },
              end: { x: bx * W, y: (1 - by) * H },
              thickness: 1.6,
              color: { type: 'RGB', red: c.r, green: c.g, blue: c.b } as never,
            })
          }
        } else {
          const { rgb } = await import('pdf-lib')
          const font = await doc.embedFont('Helvetica')
          pg.drawText(s.value, {
            x: s.x * W,
            y: (1 - s.y) * H,
            size: s.size,
            font,
            color: rgb(c.r, c.g, c.b),
          })
        }
      }
      const out = await doc.save()
      return { filename: 'annotated.pdf', bytes: out, note: `${shapes.length} annotations drawn.` }
    })

  const pageShapes = shapes.filter((s) => s.page === page)

  return (
    <ToolLayout
      title="Annotate PDF"
      description="Highlight, underline, draw or add text. Annotations are drawn into the page."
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
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Tool">
                  <Segmented
                    value={tool}
                    onChange={(v) => {
                      setTool(v)
                      setPendingText(null)
                    }}
                    options={[
                      { value: 'highlight', label: 'Highlight' },
                      { value: 'underline', label: 'Underline' },
                      { value: 'ink', label: 'Draw' },
                      { value: 'text', label: 'Text' },
                    ]}
                  />
                </Field>
                <Field label="Color">
                  <input
                    type="color"
                    className="h-9 w-16 cursor-pointer rounded-lg border border-taupe bg-lifted"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                  />
                </Field>
                {tool === 'text' && (
                  <>
                    <Field label="Text">
                      <input className={inputCls} value={textValue} onChange={(e) => setTextValue(e.target.value)} />
                    </Field>
                    <Field label="Size">
                      <input
                        type="number"
                        min={6}
                        max={72}
                        className={`${inputCls} w-20`}
                        value={size}
                        onChange={(e) => setSize(Number(e.target.value) || 16)}
                      />
                    </Field>
                  </>
                )}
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
              </div>

              {preview && (
                <div>
                  <p className="mb-2 flex items-center gap-2 text-xs text-slate">
                    {tool === 'highlight' && <><Highlighter className="h-3.5 w-3.5" /> Drag a box over text</>}
                    {tool === 'underline' && <><UnderlineIcon className="h-3.5 w-3.5" /> Drag along the text</>}
                    {tool === 'ink' && <><PenLine className="h-3.5 w-3.5" /> Draw with the mouse</>}
                    {tool === 'text' && <><Type className="h-3.5 w-3.5" /> Click where the text should start</>}
                  </p>
                  <div
                    ref={wrapRef}
                    className="relative mx-auto max-w-xl cursor-crosshair select-none overflow-hidden rounded-xl border border-taupe"
                    onMouseDown={onDown}
                    onMouseMove={onMove}
                    onMouseUp={onUp}
                    onMouseLeave={onUp}
                  >
                    <img src={preview} alt={`Page ${page}`} className="block w-full" draggable={false} />
                    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
                      {pageShapes.map((s, i) => {
                        if (s.kind === 'rect')
                          return (
                            <rect
                              key={i}
                              x={Math.min(s.x1, s.x2) * 100}
                              y={Math.min(s.y1, s.y2) * 100}
                              width={Math.abs(s.x2 - s.x1) * 100}
                              height={Math.abs(s.y2 - s.y1) * 100}
                              fill={s.color}
                              fillOpacity={0.35}
                            />
                          )
                        if (s.kind === 'line')
                          return (
                            <line
                              key={i}
                              x1={s.x1 * 100}
                              y1={s.y2 * 100}
                              x2={s.x2 * 100}
                              y2={s.y2 * 100}
                              stroke={s.color}
                              strokeWidth={0.4}
                              vectorEffect="non-scaling-stroke"
                            />
                          )
                        if (s.kind === 'ink')
                          return (
                            <polyline
                              key={i}
                              points={s.points.map(([x, y]) => `${x * 100},${y * 100}`).join(' ')}
                              fill="none"
                              stroke={s.color}
                              strokeWidth={0.5}
                              vectorEffect="non-scaling-stroke"
                            />
                          )
                        return (
                          <text key={i} x={s.x * 100} y={s.y * 100} fill={s.color} fontSize={1.5}>
                            {s.value}
                          </text>
                        )
                      })}
                      {pendingText && (
                        <circle cx={pendingText.x * 100} cy={pendingText.y * 100} r={0.8} fill="#4f8cff" />
                      )}
                    </svg>
                  </div>
                </div>
              )}

              {pendingText && (
                <div className="flex items-center gap-2">
                  <Button onClick={commitText}>Place "{textValue}" here</Button>
                  <Button variant="ghost" onClick={() => setPendingText(null)}>
                    Cancel
                  </Button>
                </div>
              )}

              <div className="flex items-center gap-3 text-sm text-slate">
                <span>
                  {shapes.length} annotation{shapes.length === 1 ? '' : 's'}
                </span>
                {shapes.length > 0 && (
                  <button
                    className="flex items-center gap-1 hover:text-canvas"
                    onClick={() => {
                      setShapes([])
                      inkShapeRef.current = null
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Clear all
                  </button>
                )}
              </div>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running} disabled={!shapes.length}>
                <Download className="h-4 w-4" /> Save annotated PDF
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
