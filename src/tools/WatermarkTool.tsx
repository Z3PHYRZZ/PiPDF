import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { runPdfTask } from '../lib/workerClient'
import { readBytes } from '../lib/pdf'

const POSITIONS = [
  'top-left', 'top-center', 'top-right',
  'center-left', 'center', 'center-right',
  'bottom-left', 'bottom-center', 'bottom-right',
]

export default function WatermarkTool() {
  const [file, setFile] = useState<File | null>(null)
  const [mode, setMode] = useState<'text' | 'image'>('text')
  const [text, setText] = useState('CONFIDENTIAL')
  const [fontSize, setFontSize] = useState(48)
  const [opacity, setOpacity] = useState(0.25)
  const [rotation, setRotation] = useState(45)
  const [color, setColor] = useState('#ff4444')
  const [position, setPosition] = useState('center')
  const [image, setImage] = useState<File | null>(null)
  const [imageScale, setImageScale] = useState(0.4)
  const [pages, setPages] = useState<'all' | 'odd' | 'even'>('all')
  const { running, error, result, run, reset } = useToolRun()

  const hexToRgb = (hex: string): [number, number, number] => {
    const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i)
    return m
      ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255]
      : [1, 0, 0]
  }

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (mode === 'text' && !text.trim()) throw new Error('Enter watermark text.')
      if (mode === 'image' && !image) throw new Error('Choose a watermark image (PNG or JPG).')
      const bytes = await readBytes(file)
      const out =
        mode === 'text'
          ? await runPdfTask({
              type: 'watermarkText',
              file: bytes,
              text,
              fontSize,
              opacity,
              rotation,
              color: hexToRgb(color),
              position,
              pages,
            })
          : await runPdfTask({
              type: 'watermarkImage',
              file: bytes,
              image: await readBytes(image!),
              opacity,
              scale: imageScale,
              position,
              pages,
            })
      return { filename: 'watermarked.pdf', bytes: out }
    })

  return (
    <ToolLayout title="Add Watermark" description="Stamp text or an image over your PDF pages.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'text', label: 'Text' },
                  { value: 'image', label: 'Image' },
                ]}
              />
              {mode === 'text' ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Text">
                    <input className={inputCls} value={text} onChange={(e) => setText(e.target.value)} />
                  </Field>
                  <Field label="Color">
                    <input
                      type="color"
                      className="h-9 w-full cursor-pointer rounded-lg border border-ink-700 bg-ink-900"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                    />
                  </Field>
                  <Field label={`Font size (${fontSize})`}>
                    <input type="range" min={12} max={120} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className="w-full" />
                  </Field>
                  <Field label={`Rotation (${rotation}°)`}>
                    <input type="range" min={0} max={90} value={rotation} onChange={(e) => setRotation(Number(e.target.value))} className="w-full" />
                  </Field>
                </div>
              ) : (
                <Field label="Watermark image (PNG or JPG)">
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    className={inputCls}
                    onChange={(e) => setImage(e.target.files?.[0] ?? null)}
                  />
                </Field>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={`Opacity (${(opacity * 100).toFixed(0)}%)`}>
                  <input type="range" min={0.05} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} className="w-full" />
                </Field>
                {mode === 'image' && (
                  <Field label={`Image size (${(imageScale * 100).toFixed(0)}% of width)`}>
                    <input type="range" min={0.1} max={1} step={0.05} value={imageScale} onChange={(e) => setImageScale(Number(e.target.value))} className="w-full" />
                  </Field>
                )}
              </div>
              <Field label="Position">
                <div className="grid grid-cols-3 gap-1">
                  {POSITIONS.map((p) => (
                    <button
                      key={p}
                      onClick={() => setPosition(p)}
                      className={`rounded-lg border px-2 py-1.5 text-xs capitalize ${
                        position === p ? 'border-accent bg-accent-soft text-accent' : 'border-ink-700 bg-ink-900 text-ink-400'
                      }`}
                    >
                      {p.replace('-', ' ')}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Pages">
                <Segmented
                  value={pages}
                  onChange={setPages}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'odd', label: 'Odd' },
                    { value: 'even', label: 'Even' },
                  ]}
                />
              </Field>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                Add watermark
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}
