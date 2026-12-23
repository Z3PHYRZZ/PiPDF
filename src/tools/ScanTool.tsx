import { useEffect, useRef, useState } from 'react'
import { Camera, Download, RefreshCw, Plus } from 'lucide-react'
import { Button, Dropzone, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, PDFDocument, rgb } from '../lib/pdf'
import { zipAndDownload } from '../lib/zip'

type Shot = { url: string; bytes: Uint8Array; w: number; h: number }

/** Turns a photo of a page into a cleaner scan: grayscale, contrast stretch. */
function cleanCanvas(source: HTMLCanvasElement, mode: 'color' | 'gray' | 'bw'): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = source.width
  out.height = source.height
  const ctx = out.getContext('2d')!
  ctx.drawImage(source, 0, 0)
  if (mode === 'color') return out
  const image = ctx.getImageData(0, 0, out.width, out.height)
  const d = image.data
  // Find the luminance range so contrast stretches to the actual paper and ink.
  let min = 255
  let max = 0
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0
    if (l < min) min = l
    if (l > max) max = l
  }
  const span = Math.max(1, max - min)
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0
    const stretched = ((l - min) / span) * 255
    const value = mode === 'bw' ? (stretched > 150 ? 255 : 0) : stretched
    d[i] = d[i + 1] = d[i + 2] = value
  }
  ctx.putImageData(image, 0, 0)
  return out
}

export default function ScanTool() {
  const [shots, setShots] = useState<Shot[]>([])
  const [mode, setMode] = useState<'color' | 'gray' | 'bw'>('gray')
  const [pageSize, setPageSize] = useState<'a4' | 'letter'>('a4')
  const [autoEnhance, setAutoEnhance] = useState(true)
  const [streaming, setStreaming] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const cancelledRef = useRef(false)
  const { running, error, result, run, reset, setError } = useToolRun()

  useEffect(() => {
    cancelledRef.current = false
    return () => {
      cancelledRef.current = true
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [])

  // Attach the live stream to the <video> once it mounts. React renders
  // the video element after `streaming` flips; this effect owns the
  // attachment so the preview is never blank.
  useEffect(() => {
    const v = videoRef.current
    const stream = streamRef.current
    if (!streaming || !v || !stream) return
    if (v.srcObject !== stream) v.srcObject = stream
    v.play().catch(() => {
      /* autoplay rejected; the user gesture already granted permission, so
         the stream is still live and a second tap on Capture will retry. */
    })
  }, [streaming])

  const startCamera = async () => {
    try {
      // getUserMedia can hang indefinitely (headless contexts, blocked
      // permissions UI, or a device with no camera). Bound the wait so the
      // button always responds with a message instead of silently doing
      // nothing.
      const stream = await Promise.race([
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Camera request timed out. No device answered within 8 seconds.')), 8000),
        ),
      ])
      if (cancelledRef.current) {
        // User navigated away while permission was pending: drop the stream.
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = stream
      setStreaming(true)
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      setError(err.name === 'NotAllowedError'
        ? 'Camera access blocked. Allow camera access in this page, then click Open camera again.'
        : `Camera unavailable: ${err.message}`)
    }
  }

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setStreaming(false)
  }

  const hasCameraSupport = typeof MediaStream === 'function' && typeof navigator.mediaDevices?.getUserMedia === 'function'

  const capture = () => {
    const video = videoRef.current
    if (!video) return
    if (!video.videoWidth) {
      setError('Camera is still starting. Wait a moment and try again.')
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')!.drawImage(video, 0, 0)
    const processed = autoEnhance ? cleanCanvas(canvas, mode) : canvas
    const url = processed.toDataURL('image/jpeg', 0.9)
    const b64 = url.split(',')[1]
    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    setShots((prev) => [...prev, { url, bytes, w: processed.width, h: processed.height }])
  }

  const addFiles = async (files: File[]) => {
    const next: Shot[] = []
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue
      const bitmap = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
      const processed = autoEnhance ? cleanCanvas(canvas, mode) : canvas
      const url = processed.toDataURL('image/jpeg', 0.9)
      const b64 = url.split(',')[1]
      const binary = atob(b64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      next.push({ url, bytes, w: processed.width, h: processed.height })
    }
    setShots((prev) => [...prev, ...next])
  }

  const doRun = () =>
    run(async () => {
      if (!shots.length) throw new Error('Capture or add at least one page.')
      const doc = await PDFDocument.create()
      const [pw, ph] = pageSize === 'a4' ? [595, 842] : [612, 792]
      for (const shot of shots) {
        const img = await doc.embedJpg(shot.bytes)
        const page = doc.addPage([pw, ph])
        const margin = 12
        const scale = Math.min((pw - margin * 2) / img.width, (ph - margin * 2) / img.height)
        const w = img.width * scale
        const h = img.height * scale
        page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h })
      }
      const out = await doc.save({ useObjectStreams: true })
      return { filename: 'scan.pdf', bytes: out, note: `${shots.length} page(s) at ${pageSize.toUpperCase()}.` }
    })

  return (
    <ToolLayout
      title="Scan to PDF"
      description="Capture pages with your camera or add photos, then build a clean PDF."
    >
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            {streaming ? (
              <>
                <Button onClick={capture}>
                  <Camera className="h-4 w-4" /> Capture page
                </Button>
                <Button variant="ghost" onClick={stopCamera}>
                  Stop camera
                </Button>
              </>
            ) : (
              <>
                {hasCameraSupport ? (
                  <Button onClick={startCamera}>
                    <Camera className="h-4 w-4" /> Open camera
                  </Button>
                ) : (
                  <Button variant="ghost" disabled>
                    <Camera className="h-4 w-4" /> Camera (unsupported)
                  </Button>
                )}
              </>
            )}
          </div>

          {error && <ErrorNote message={error} />}

          {streaming && (
            <div className="mx-auto max-w-md overflow-hidden rounded-xl border border-taupe bg-black">
              <video ref={videoRef} className="block w-full" playsInline muted />
            </div>
          )}

          <Dropzone
            accept="image/*"
            onFiles={addFiles}
            hint="Or add photos from your device (JPG, PNG, WebP)"
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Enhancement">
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'color', label: 'Color' },
                  { value: 'gray', label: 'Gray' },
                  { value: 'bw', label: 'B/W' },
                ]}
              />
            </Field>
            <Field label="Page size">
              <select className={inputCls} value={pageSize} onChange={(e) => setPageSize(e.target.value as 'a4' | 'letter')}>
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
              </select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-charcoal">
            <input type="checkbox" className="h-4 w-4 accent-signal" checked={autoEnhance} onChange={(e) => setAutoEnhance(e.target.checked)} />
            Auto-enhance (contrast stretch)
          </label>

          {shots.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm text-slate">
                <span>{shots.length} page(s)</span>
                <button className="flex items-center gap-1 hover:text-canvas" onClick={() => setShots([])}>
                  <RefreshCw className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {shots.map((s, i) => (
                  <div key={i} className="relative overflow-hidden rounded-lg border border-taupe">
                    <img src={s.url} alt={`Page ${i + 1}`} className="w-full" />
                    <button
                      className="absolute right-1 top-1 rounded bg-black/70 px-1.5 text-xs text-canvas"
                      onClick={() => setShots((prev) => prev.filter((_, j) => j !== i))}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Button onClick={doRun} loading={running} disabled={!shots.length}>
            <Download className="h-4 w-4" /> Build PDF ({shots.length || 0} pages)
          </Button>
        </div>
      )}
    </ToolLayout>
  )
}
