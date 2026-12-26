import { StandardFonts, degrees, rgb } from 'pdf-lib'
import { loadPdfLib } from './pdf'

/**
 * OCR searchable layer.
 *
 * The layer is drawn onto the ORIGINAL pages (loaded, not rebuilt), so
 * vector text, links, annotations, form fields, outline and metadata
 * survive. The previous implementation rebuilt every page as a JPEG
 * render, silently destroying all of that.
 *
 * Word boxes come from OCR over a pdf.js render: display space, origin at
 * the top-left of the rotated CropBox, y down, in PDF points (canvas px
 * divided by render scale). Drawing happens in unrotated PDF user space,
 * so each anchor is mapped through the page's CropBox origin and /Rotate.
 */

export type OcrWord = {
  text: string
  /** Display-space box in points: x right, y down from the CropBox top. */
  bbox: { x0: number; y0: number; x1: number; y1: number }
}

export type SearchableResult = {
  bytes: Uint8Array
  placedWords: number
  /** Words the WinAnsi font cannot encode even after de-accenting. */
  skippedWords: number
  /** Words placed with accents stripped so the font could encode them. */
  deaccentedWords: number
  /** Pages that received no words (blank / nothing recognized). */
  emptyPages: number[]
}

type CropBox = { x: number; y: number; width: number; height: number }

function normalizeRotation(rotation: number): number {
  return ((rotation % 360) + 360) % 360
}

/**
 * Map a display-space point (dx right, dy down from the rotated CropBox's
 * top-left, in points) to unrotated PDF user space.
 */
export function displayToUserSpace(
  dx: number,
  dy: number,
  cropBox: CropBox,
  rotation: number,
): { x: number; y: number } {
  const { x: cx, y: cy, width: w, height: h } = cropBox
  // Display dimensions swap for quarter turns.
  const displayW = rotation % 180 === 0 ? w : h
  const displayH = rotation % 180 === 0 ? h : w
  let u: number // right from CropBox left, unrotated
  let v: number // up from CropBox bottom, unrotated
  switch (normalizeRotation(rotation)) {
    case 90:
      u = dy
      v = dx
      break
    case 180:
      u = displayW - dx
      v = dy
      break
    case 270:
      u = displayH - dy
      v = displayW - dx
      break
    default: // 0
      u = dx
      v = displayH - dy
  }
  return { x: cx + u, y: cy + v }
}

/**
 * Rotation (degrees, counter-clockwise in user space) that makes drawn
 * text read left-to-right in display space on a page with this /Rotate.
 */
export function textAngleForRotation(rotation: number): number {
  switch (normalizeRotation(rotation)) {
    case 90:
      return 90
    case 180:
      return 180
    case 270:
      return 270
    default:
      return 0
  }
}

/** Strip combining marks: "ā" -> "a". Keeps the word searchable. */
function deaccent(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

/**
 * Draw invisible OCR words onto the original document's pages.
 * `pages[i]` holds the words for page i (empty array = leave page alone).
 * The input bytes are never mutated; a new byte array is returned.
 */
export async function addSearchableTextLayer(
  originalBytes: Uint8Array,
  pages: OcrWord[][],
): Promise<SearchableResult> {
  // Shared loader: encrypted input (incl. owner-password-only) fails with
  // a route to Unlock instead of pdf-lib's cryptic rewrite error.
  const doc = await loadPdfLib(originalBytes)
  const font = await doc.embedFont(StandardFonts.Helvetica)
  let placedWords = 0
  let skippedWords = 0
  let deaccentedWords = 0
  const emptyPages: number[] = []

  const pageCount = Math.min(doc.getPageCount(), pages.length)
  for (let i = 0; i < pageCount; i++) {
    const words = pages[i] ?? []
    const page = doc.getPage(i)
    const cropBox = page.getCropBox()
    const rotation = page.getRotation().angle
    const angle = textAngleForRotation(rotation)
    let placedOnPage = 0

    for (const word of words) {
      const raw = word.text.trim()
      if (!raw) continue
      let text = raw
      try {
        font.encodeText(text)
      } catch {
        const stripped = deaccent(raw)
        try {
          font.encodeText(stripped)
          text = stripped
          deaccentedWords++
        } catch {
          skippedWords++
          continue
        }
      }
      const { x0, y0, x1, y1 } = word.bbox
      const w = x1 - x0
      const h = y1 - y0
      if (!(w > 0) || !(h > 0)) {
        skippedWords++
        continue
      }
      let size = h * 0.85
      const measured = font.widthOfTextAtSize(text, size)
      if (measured > w && measured > 0) size *= w / measured
      if (size < 1) size = 1
      // Baseline sits near the box bottom, centred like the old renderer.
      const anchor = displayToUserSpace(x0, y1 - (h - size) / 2, cropBox, rotation)
      page.drawText(text, {
        x: anchor.x,
        y: anchor.y,
        size,
        font,
        color: rgb(0, 0, 0),
        opacity: 0,
        rotate: degrees(angle),
      })
      placedWords++
      placedOnPage++
    }
    if (placedOnPage === 0) emptyPages.push(i + 1)
  }
  // Pages beyond the OCR list (should not happen) count as empty too.
  for (let i = pageCount; i < doc.getPageCount(); i++) emptyPages.push(i + 1)

  return {
    bytes: await doc.save({ useObjectStreams: true }),
    placedWords,
    skippedWords,
    deaccentedWords,
    emptyPages,
  }
}
