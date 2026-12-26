import { useEffect, useRef, useState } from 'react'
import { Camera, Download, RefreshCw, RotateCw } from 'lucide-react'
import { Button, Dropzone, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { PDFDocument } from '../lib/pdf'
import { requestCameraStream, stopStream, type CameraRequest } from '../lib/cameraStream'
import { runBatch, failureNote } from '../lib/batch'
import { downscaleSize, enhancePixels, type EnhanceMode } from '../lib/scanEnhance'

/**
 * A captured/added page. The ORIGINAL (downscaled to A4@300dpi at most)
 * is kept as a Blob; enhancement is applied at preview and build time,
 * so changing Gray/B/W/Color after capturing actually changes the output.
 */
type Shot = {
  id: number
  blob: Blob
  url: string
  w: number
  h: number
  rotation: 0 | 90 | 180 | 270
  downscaled: boolean
}

let nextId = 1

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('image encode failed'))),
      type,
      quality,
    )
  })
}

/** Draw a source onto a canvas, applying rotation and enhancement. */
async function renderShot(
  shot: Shot,
  mode: EnhanceMode,
  autoEnhance: boolean,
  maxEdge?: number,
): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(shot.blob)
  try {
    const rotated = shot.rotation === 90 || shot.rotation === 270
    let w = rotated ? bitmap.height : bitmap.width
    let h = rotated ? bitmap.width : bitmap.height
    if (maxEdge && Math.max(w, h) > maxEdge) {
      const scale = maxEdge / Math.max(w, h)
      w = Math.max(1, Math.round(w * scale))
      h = Math.max(1, Math.round(h * scale))
    }
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('could not create a 2D canvas context')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.save()
    ctx.translate(w / 2, h / 2)
    ctx.rotate((shot.rotation * Math.PI) / 180)
    const dw = rotated ? h : w
    const dh = rotated ? w : h
    ctx.drawImage(bitmap, -dw / 2, -dh / 2, dw, dh)
    ctx.restore()
    const image = ctx.getImageData(0, 0, w, h)
    enhancePixels(image.data, w, h, mode, autoEnhance)
    ctx.putImageData(image, 0, 0)
    return canvas
  } finally {
    bitmap.close()
  }
}

export default function ScanTool() {
  const [shots, setShots] = useState<Shot[]>([])
  const [previews, setPreviews] = useState<Record<number, string>>({})
  const [mode, setMode] = useState<EnhanceMode>('gray')
  const [pageSize, setPageSize] = useState<'a4' | 'letter'>('a4')
  const [autoEnhance, setAutoEnhance] = useState(true)
  const [streaming, setStreaming] = useState(false)
  const [starting, setStarting] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const pendingRef = useRef<CameraRequest | null>(null)
  const cancelledRef = useRef(false)
  const previewToken = useRef(0)
  const { running, error, result, run, reset, setError } = useToolRun()

  useEffect(() => {
    cancelledRef.current = false
    return () => {
      cancelledRef.current = true
      pendingRef.current?.cancel()
      pendingRef.current = null
      stopStream(streamRef.current)
      streamRef.current = null
    }
  }, [])

  // Revoke object URLs when shots are removed/cleared/unmounted.
  const shotsRef = useRef<Shot[]>([])
  shotsRef.current = shots
  useEffect(
    () => () => {
      shotsRef.current.forEach((s) => URL.revokeObjectURL(s.url))
    },
    [],
  )

  // Previews reflect the CURRENT enhancement settings.
  useEffect(() => {
    const token = ++previewToken.current
    let urls: string[] = []
    ;(async () => {
      const next: Record<number, string> = {}
      for (const shot of shots) {
        try {
          const canvas = await renderShot(shot, mode, autoEnhance, 480)
          const blob = await canvasToBlob(canvas, 'image/jpeg', 0.8)
          const url = URL.createObjectURL(blob)
          urls.push(url)
          next[shot.id] = url
        } catch {
          next[shot.id] = shot.url
        }
      }
      if (previewToken.current === token) {
        setPreviews((prev) => {
          Object.values(prev).forEach((u) => {
            if (!urls.includes(u) && !shotsRef.current.some((s) => s.url === u)) {
              URL.revokeObjectURL(u)
            }
          })
          return next
        })
      } else {
        urls.forEach((u) => URL.revokeObjectURL(u))
        urls = []
      }
    })()
  }, [shots, mode, autoEnhance])

  const attachVideo = (video: HTMLVideoElement | null) => {
    videoRef.current = video
    const stream = streamRef.current
    if (video && stream && video.srcObject !== stream) {
      video.srcObject = stream
      video.play().catch(() => {})
    }
  }

  const stopCamera = () => {
    pendingRef.current?.cancel()
    pendingRef.current = null
    stopStream(streamRef.current)
    streamRef.current = null
    setStreaming(false)
    setStarting(false)
  }

  useEffect(() => {
    if (result) stopCamera()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result])

  const startCamera = async () => {
    if (starting || streaming) return
    setStarting(true)
    try {
      const request = requestCameraStream(
        () =>
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
          }),
        8000,
      )
      pendingRef.current = request
      const stream = await request.promise
      if (cancelledRef.current) {
        stopStream(stream)
        return
      }
      streamRef.current = stream
      setStreaming(true)
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      if (!cancelledRef.current) {
        setError(
          err.name === 'NotAllowedError'
            ? 'Camera access blocked. Allow camera access in this page, then click Open camera again.'
            : `Camera unavailable: ${err.message}`,
        )
      }
    } finally {
      pendingRef.current = null
      if (!cancelledRef.current) setStarting(false)
    }
  }

  const hasCameraSupport =
    typeof MediaStream === 'function' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'

  /** Store a decoded source as an original shot (downscaled cap only). */
  const storeSource = async (
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
    sourceW: number,
    sourceH: number,
  ): Promise<Shot> => {
    const { width, height, scaled } = downscaleSize(sourceW, sourceH)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('could not create a 2D canvas context')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    draw(ctx, width, height)
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.92)
    return {
      id: nextId++,
      blob,
      url: URL.createObjectURL(blob),
      w: width,
      h: height,
      rotation: 0,
      downscaled: scaled,
    }
  }

  const capture = async () => {
    const video = videoRef.current
    if (!video) return
    if (!video.videoWidth) {
      setError('Camera is still starting. Wait a moment and try again.')
      return
    }
    try {
      const shot = await storeSource(
        (ctx, w, h) => ctx.drawImage(video, 0, 0, w, h),
        video.videoWidth,
        video.videoHeight,
      )
      setShots((prev) => [...prev, shot])
    } catch (e) {
      setError(`Capture failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const addFiles = async (files: File[]) => {
    const { successes, failures } = await runBatch(files, (f) => f.name, async (file) => {
      const isHeic = /\.(heic|heif)$/i.test(file.name) || /image\/hei[cf]/.test(file.type)
      if (!isHeic && !file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name)) {
        throw new Error('not an image')
      }
      // Some browsers (Safari) decode HEIC; try, and only then explain.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
        .catch(() => createImageBitmap(file))
        .catch(() => {
          throw new Error(
            isHeic
              ? 'HEIC photos cannot be decoded in this browser — export as JPG first'
              : 'could not be decoded (corrupt or unsupported format)',
          )
        })
      try {
        return await storeSource(
          (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
          bitmap.width,
          bitmap.height,
        )
      } finally {
        bitmap.close()
      }
    })
    if (successes.length) setShots((prev) => [...prev, ...successes.map((s) => s.value)])
    if (failures.length) setError(`Could not add some files. ${failureNote(failures)}.`)
  }

  const removeShot = (id: number) => {
    setShots((prev) => {
      const shot = prev.find((s) => s.id === id)
      if (shot) URL.revokeObjectURL(shot.url)
      return prev.filter((s) => s.id !== id)
    })
  }
  const clearShots = () => {
    shots.forEach((s) => URL.revokeObjectURL(s.url))
    setShots([])
  }
  const rotateShot = (id: number) =>
    setShots((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, rotation: (((s.rotation + 90) % 360) as Shot['rotation']) } : s,
      ),
    )

  const doRun = () =>
    run(async (setProgress) => {
      if (!shots.length) throw new Error('Capture or add at least one page.')
      const doc = await PDFDocument.create()
      const [short, long] = pageSize === 'a4' ? [595, 842] : [612, 792]
      for (let i = 0; i < shots.length; i++) {
        setProgress(`Building page ${i + 1} / ${shots.length}`)
        const canvas = await renderShot(shots[i], mode, autoEnhance)
        const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9)
        const img = await doc.embedJpg(new Uint8Array(await blob.arrayBuffer()))
        // Landscape pages get a landscape sheet instead of a tiny
        // letterbox on a portrait page.
        const landscape = canvas.width > canvas.height
        const [pw, ph] = landscape ? [long, short] : [short, long]
        const page = doc.addPage([pw, ph])
        const margin = 12
        const scale = Math.min((pw - margin * 2) / img.width, (ph - margin * 2) / img.height)
        const w = img.width * scale
        const h = img.height * scale
        page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h })
      }
      const out = await doc.save({ useObjectStreams: true })
      const now = new Date()
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
      const downscaled = shots.filter((s) => s.downscaled).length
      const notes = [
        `${shots.length} page(s) at ${pageSize.toUpperCase()}, ${mode === 'bw' ? 'black & white' : mode}${autoEnhance ? ' with auto-enhance' : ''}.`,
      ]
      if (downscaled) notes.push(`${downscaled} photo(s) downscaled to A4 at 300 DPI to keep the file manageable.`)
      return { filename: `scan-${stamp}.pdf`, bytes: out, note: notes.join(' ') }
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
            ) : hasCameraSupport ? (
              <Button onClick={startCamera} disabled={starting} loading={starting}>
                <Camera className="h-4 w-4" /> {starting ? 'Opening camera…' : 'Open camera'}
              </Button>
            ) : (
              <Button variant="ghost" disabled>
                <Camera className="h-4 w-4" /> Camera (unsupported)
              </Button>
            )}
          </div>

          {error && <ErrorNote message={error} />}

          {streaming && (
            <div className="mx-auto max-w-md overflow-hidden rounded-xl border border-taupe bg-black">
              <video ref={attachVideo} className="block w-full" playsInline muted />
            </div>
          )}

          <Dropzone
            accept="image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif"
            onFiles={addFiles}
            hint="Or add photos from your device (JPG, PNG, WebP). HEIC cannot be decoded here — export as JPG first."
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Enhancement (applies to all pages, preview updates)">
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
              <select
                className={inputCls}
                value={pageSize}
                onChange={(e) => setPageSize(e.target.value as 'a4' | 'letter')}
              >
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
              </select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-charcoal">
            <input
              type="checkbox"
              className="h-4 w-4 accent-signal"
              checked={autoEnhance}
              onChange={(e) => setAutoEnhance(e.target.checked)}
            />
            Auto-enhance (contrast stretch; B/W adapts to shadows)
          </label>

          {shots.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm text-slate">
                <span>{shots.length} page(s)</span>
                <button className="flex items-center gap-1 hover:text-canvas" onClick={clearShots}>
                  <RefreshCw className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {shots.map((s, i) => (
                  <div key={s.id} className="relative overflow-hidden rounded-lg border border-taupe">
                    <img src={previews[s.id] ?? s.url} alt={`Page ${i + 1}`} className="w-full" />
                    <button
                      aria-label={`Rotate page ${i + 1}`}
                      className="absolute left-1 top-1 rounded bg-black/70 p-1 text-xs text-canvas"
                      onClick={() => rotateShot(s.id)}
                    >
                      <RotateCw className="h-3 w-3" aria-hidden="true" />
                    </button>
                    <button
                      aria-label={`Remove page ${i + 1}`}
                      className="absolute right-1 top-1 rounded bg-black/70 px-1.5 text-xs text-canvas"
                      onClick={() => removeShot(s.id)}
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
