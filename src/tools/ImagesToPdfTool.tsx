import { useState } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { Dropzone, Button, ErrorNote, Field, Segmented, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, formatBytes } from '../lib/pdf'
import { runBatch, failureNote } from '../lib/batch'
import {
  ImagesPdfBuilder,
  isAnimatedPng,
  jpegComponentCount,
  sniffImageType,
} from '../lib/imagesToPdf'

/**
 * Decode an image pdf-lib cannot embed directly (WebP, GIF, BMP, AVIF,
 * CMYK JPEG, animated PNG…) through the browser and re-encode as PNG.
 * imageOrientation 'from-image' applies EXIF rotation during decode.
 * Animated images decode to their first frame.
 */
async function transcodeToPng(file: File): Promise<Uint8Array> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    bitmap = await createImageBitmap(file)
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('could not create a 2D canvas context')
    ctx.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('PNG re-encode failed')
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    bitmap.close()
  }
}

export default function ImagesToPdfTool() {
  const [files, setFiles] = useState<File[]>([])
  const [pageSize, setPageSize] = useState<'a4' | 'letter' | 'original'>('a4')
  const [margin, setMargin] = useState<'0' | '36'>('0')
  const [fit, setFit] = useState<'fit' | 'fill'>('fit')
  const { running, progress, error, result, run, reset } = useToolRun()

  const move = (index: number, delta: number) => {
    setFiles((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const doRun = () =>
    run(async (setProgress) => {
      if (!files.length) throw new Error('Choose at least one image.')
      // Guardrail instead of a tab OOM: the output PDF holds every image.
      const totalBytes = files.reduce((sum, f) => sum + f.size, 0)
      if (files.length > 200 || totalBytes > 500 * 1024 * 1024) {
        throw new Error(
          `That batch is too large to build safely in the browser (${files.length} files, ${formatBytes(totalBytes)}). Split it into batches of at most 200 images / 500 MB.`,
        )
      }
      const builder = new ImagesPdfBuilder({
        pageSize,
        margin: Number(margin),
        fit,
      })
      const transcoded: string[] = []
      // Shared batch runner: one bad file keeps the rest, failures named.
      // Each file is read, embedded and released before the next, so peak
      // memory does not hold the whole batch at once.
      const { failures } = await runBatch(
        files,
        (f) => f.name,
        async (file) => {
          const bytes = new Uint8Array(await readBytes(file))
          const type = sniffImageType(bytes)
          const needsTranscode =
            (type !== 'jpeg' && type !== 'png') ||
            (type === 'jpeg' && jpegComponentCount(bytes) === 4) ||
            (type === 'png' && isAnimatedPng(bytes))
          if (needsTranscode) {
            const png = await transcodeToPng(file)
            transcoded.push(file.name)
            if (!(await builder.add({ name: file.name, bytes: png }))) {
              throw new Error('could not be embedded after decoding')
            }
          } else if (!(await builder.add({ name: file.name, bytes }))) {
            throw new Error('could not be embedded')
          }
          return file.name
        },
        (index, total) => setProgress(`Image ${index + 1} / ${total}`),
      )
      let out
      try {
        out = await builder.finish()
      } catch (e) {
        const detail = failures.length ? ` ${failureNote(failures)}.` : ''
        throw new Error(`${e instanceof Error ? e.message : String(e)}${detail}`)
      }
      const notes = [`${out.pageCount} page(s) created.`]
      if (out.reoriented.length) notes.push(`EXIF orientation applied to ${out.reoriented.join(', ')}.`)
      if (transcoded.length) {
        notes.push(
          `${transcoded.join(', ')} decoded in the browser and re-encoded (animated images use their first frame).`,
        )
      }
      if (out.lowResolution.length) {
        notes.push(
          `${out.lowResolution.join(', ')} placed below 96 DPI and may print soft — try "Original size" pages or a smaller page.`,
        )
      }
      if (out.assumedDensity.length) {
        notes.push(`No density metadata in ${out.assumedDensity.join(', ')}; 96 DPI assumed for page size.`)
      }
      if (failures.length) notes.push(failureNote(failures) + '.')
      const firstStem = files[0].name.replace(/\.[^.]+$/, '').replace(/[^a-z0-9-_]+/gi, '-')
      return {
        filename: files.length === 1 && firstStem ? `${firstStem}.pdf` : 'images.pdf',
        bytes: out.bytes,
        note: notes.join(' '),
      }
    })

  return (
    <ToolLayout title="Images to PDF" description="Turn JPG, PNG or WebP images into a PDF, one image per page.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          <Dropzone
            accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
            onFiles={(f) => setFiles((prev) => [...prev, ...f])}
            hint="JPG, PNG or WebP. Phone-photo rotation (EXIF) is applied automatically. Reorder with the arrows."
          />
          {files.length > 0 && (
            <ul className="space-y-1.5">
              {files.map((f, i) => (
                <li
                  key={`${f.name}-${i}`}
                  className="flex items-center gap-2 rounded-lg border border-taupe bg-lifted px-3 py-1.5 text-sm"
                >
                  <span className="text-slate">{i + 1}.</span>
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="text-slate">{formatBytes(f.size)}</span>
                  <button aria-label={`Move ${f.name} up`} disabled={i === 0 || running}
                    className="p-1 hover:text-ink disabled:opacity-30" onClick={() => move(i, -1)}>
                    <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button aria-label={`Move ${f.name} down`} disabled={i === files.length - 1 || running}
                    className="p-1 hover:text-ink disabled:opacity-30" onClick={() => move(i, 1)}>
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button aria-label={`Remove ${f.name}`} disabled={running}
                    className="p-1 hover:text-ink disabled:opacity-30"
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Page size">
              <select className={inputCls} value={pageSize}
                onChange={(e) => setPageSize(e.target.value as typeof pageSize)}>
                <option value="a4">A4</option>
                <option value="letter">Letter</option>
                <option value="original">Original size (from DPI)</option>
              </select>
            </Field>
            <Field label="Margin">
              <Segmented value={margin} onChange={setMargin}
                options={[{ value: '0', label: 'None' }, { value: '36', label: '12 mm' }]} />
            </Field>
            <Field label="Fit">
              <Segmented value={fit} onChange={setFit}
                options={[{ value: 'fit', label: 'Fit whole image' }, { value: 'fill', label: 'Fill page (crop)' }]} />
            </Field>
          </div>
          {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
          {error && <ErrorNote message={error} />}
          <Button onClick={doRun} loading={running} disabled={!files.length}>
            Convert {files.length || ''} image{files.length === 1 ? '' : 's'} to PDF
          </Button>
        </div>
      )}
    </ToolLayout>
  )
}
