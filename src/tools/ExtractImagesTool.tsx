import { useState } from 'react'
import { Dropzone, FileChips, Button, ErrorNote, Field, Segmented } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { readBytes, loadPdfJs } from '../lib/pdf'
import { zipEntries } from '../lib/zip'
import {
  classifyImageOp,
  encodeImage,
  extractRawJpegImages,
  imageFingerprint,
  imageHasAlpha,
  resolvePdfImage,
  type PdfImageData,
  type RawJpegImage,
} from '../lib/extractImages'

function stem(name: string): string {
  return name.replace(/\.pdf$/i, '').replace(/[^a-z0-9-_]+/gi, '-') || 'document'
}
const pad = (n: number, total: number) => String(n).padStart(Math.max(2, String(total).length), '0')

export default function ExtractImagesTool() {
  const [file, setFile] = useState<File | null>(null)
  const [format, setFormat] = useState<'png' | 'jpeg'>('png')
  const { running, progress, error, result, run, reset, cancel } = useToolRun()

  const doRun = () =>
    run(async (setProgress, signal) => {
      if (!file) throw new Error('Choose a PDF first.')
      setProgress('Scanning for images...')
      const bytes = new Uint8Array(await readBytes(file))
      const doc = await loadPdfJs(bytes)
      try {
        // Original embedded JPEGs can be handed back untouched in JPEG
        // mode instead of a much larger re-encode.
        let rawJpegs: RawJpegImage[] = []
        if (format === 'jpeg') {
          rawJpegs = await extractRawJpegImages(bytes).catch(() => [])
        }
        const rawUsed = new Set<number>()
        let rawTaken = 0
        let alphaFlattened = 0

        const seen = new Set<string>()
        const seenContent = new Set<string>()
        const found: { name: string; blob: Blob }[] = []
        let duplicates = 0
        let skipped = 0
        let unsupported = 0
        const skipReasons: string[] = []
        const base = stem(file.name)

        const takeRaw = (page: number, img: PdfImageData): RawJpegImage | null => {
          const w = img.bitmap?.width ?? img.width
          const h = img.bitmap?.height ?? img.height
          // Match by page+dimensions only when unambiguous: two same-size
          // JPEGs on one page could otherwise swap bytes. Ambiguous cases
          // fall back to the decoded re-encode, which is always correct.
          const candidates = rawJpegs
            .map((r, i) => ({ r, i }))
            .filter(({ r, i }) => !rawUsed.has(i) && r.page === page && r.width === w && r.height === h)
          if (candidates.length !== 1) return null
          const idx = candidates[0].i
          rawUsed.add(idx)
          return rawJpegs[idx]
        }

        const addImage = async (page: number, img: PdfImageData, allowRaw: boolean) => {
          const raw = allowRaw && format === 'jpeg' && !imageHasAlpha(img) ? takeRaw(page, img) : null
          let blob: Blob
          let ext: string
          if (raw) {
            blob = new Blob([raw.bytes.buffer as ArrayBuffer], { type: 'image/jpeg' })
            ext = 'jpg'
            rawTaken++
          } else {
            if (format === 'jpeg' && imageHasAlpha(img)) alphaFlattened++
            blob = await encodeImage(img, format)
            ext = format === 'jpeg' ? 'jpg' : 'png'
          }
          const fingerprint = imageFingerprint(new Uint8Array(await blob.arrayBuffer()))
          if (seenContent.has(fingerprint)) {
            duplicates++
            return
          }
          seenContent.add(fingerprint)
          found.push({
            name: `${base}-p${pad(page, doc.numPages)}-${pad(found.length + 1, 99)}.${ext}`,
            blob,
          })
        }

        for (let i = 1; i <= doc.numPages; i++) {
          if (signal.aborted) throw new Error('Cancelled.')
          const page = await doc.getPage(i)
          try {
            const ops = await page.getOperatorList()
            for (let j = 0; j < ops.fnArray.length; j++) {
              const op = classifyImageOp(ops.fnArray[j], ops.argsArray[j])
              if (!op) continue
              if (op.kind === 'unsupported') { unsupported++; continue }
              const images: { img?: PdfImageData; name?: string }[] =
                op.kind === 'named' ? [{ name: op.name }]
                : op.kind === 'inline' ? [{ img: op.image }]
                : op.images.map((img) => ({ img }))
              for (const entry of images) {
                if (entry.name) {
                  if (seen.has(entry.name)) { duplicates++; continue }
                  seen.add(entry.name)
                }
                try {
                  const img = entry.name ? await resolvePdfImage(page, entry.name) : entry.img!
                  await addImage(i, img, Boolean(entry.name))
                } catch (e) {
                  skipped++
                  const reason = e instanceof Error ? e.message : String(e)
                  if (skipReasons.length < 3 && !skipReasons.includes(reason)) skipReasons.push(reason)
                }
              }
            }
          } finally {
            page.cleanup()
          }
          setProgress(`Page ${i} / ${doc.numPages}`)
        }

        const notes: string[] = []
        if (rawTaken) notes.push(`${rawTaken} embedded JPEG(s) extracted in original form`)
        if (alphaFlattened) notes.push(`${alphaFlattened} transparent image(s) flattened onto white for JPEG`)
        if (duplicates) notes.push(`${duplicates} duplicate/repeat image(s) skipped`)
        if (skipped) notes.push(`${skipped} image(s) could not be decoded (${skipReasons.join('; ')})`)
        if (unsupported) notes.push(`${unsupported} solid-colour/grouped mask(s) not extracted`)
        const suffix = notes.length ? ` ${notes.join('. ')}.` : ''

        if (!found.length) {
          throw new Error(
            skipped || unsupported
              ? `No images could be extracted.${suffix}`
              : 'No extractable images found (they may be vector graphics).',
          )
        }
        if (found.length === 1) {
          return {
            filename: found[0].name,
            bytes: null,
            blob: found[0].blob,
            note: `1 image extracted.${suffix}`,
          }
        }
        const zipBlob = await zipEntries(found.map((f) => ({ name: f.name, data: f.blob })))
        return {
          filename: `${base}-images.zip`,
          bytes: null,
          blob: zipBlob,
          note: `${found.length} images extracted.${suffix}`,
        }
      } finally {
        await doc.destroy().catch(() => {})
      }
    })

  return (
    <ToolLayout title="Extract Images" description="Pull embedded raster images out of a PDF.">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <Field label="Output format">
                <Segmented
                  value={format}
                  onChange={setFormat}
                  options={[
                    { value: 'png', label: 'PNG (keeps transparency)' },
                    { value: 'jpeg', label: 'JPEG (smaller, originals kept)' },
                  ]}
                />
              </Field>
              <p className="text-sm text-slate">
                Images are decoded to sRGB; embedded colour profiles are not carried over, and
                very large images may be downscaled by the PDF renderer. In JPEG mode, embedded
                JPEG photos are extracted byte-for-byte where possible.
              </p>
              {progress && <p className="animate-pulse-soft text-sm text-clay">{progress}</p>}
              {error && <ErrorNote message={error} />}
              <div className="flex gap-2">
                <Button onClick={doRun} loading={running}>
                  Extract images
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
