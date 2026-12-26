import { readBytes, loadPdfJs } from './pdf'
import { countSuspiciousChars, normalizeExtractedText } from './textNormalize'

export { countSuspiciousChars, normalizeExtractedText } from './textNormalize'

export type TextLine = {
  page: number
  text: string
  /** font size in points, from the transform matrix */
  size: number
  /** baseline x/y in PDF user space, origin bottom-left */
  x: number
  y: number
  width: number
  bold: boolean
  italic?: boolean
  /** External hyperlink covering this line, when a link annotation matches. */
  link?: string
  /** 0-based column when a consistent multi-column layout was detected */
  column?: number
}

export type PageText = {
  page: number
  width: number
  height: number
  lines: TextLine[]
}

export type PdfText = {
  pages: PageText[]
  totalChars: number
  /** Any extractable text at all (a 39-character document is still a document). */
  hasText: boolean
  /** Pages with no extractable text (scans mixed into a text document). */
  emptyPages?: number
  /** Running header/footer lines removed across pages. */
  strippedHeaders?: number
  /** Visible annotations/comments not carried into text output. */
  annotationCount?: number
  /** Private-use/replacement/control glyphs: a broken ToUnicode map, disclosed. */
  suspiciousChars?: number
}

/** Safe output base name from a PDF filename (no path separators, no bare ".pdf"). */
export function outputBaseName(fileName: string, fallback: string): string {
  const base = fileName
    .split(/[\\/]/)
    .pop()!
    .replace(/\.pdf$/i, '')
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .trim()
    .replace(/[. ]+$/, '')
    .trim()
  return base || fallback
}

/** A raw pdf.js text item (the subset we rely on). */
export type RawTextItem = {
  str?: string
  transform?: number[]
  width?: number
  height?: number
  fontName?: string
}

type Rgb = [number, number, number]
type Rect = { x0: number; y0: number; x1: number; y1: number }

/** One text-showing operation with the graphics state that painted it. */
export type ShowEvent = {
  text: string
  seq: number
  fillColor: Rgb | null
  strokeColor: Rgb | null
  fillAlpha: number
  strokeAlpha: number
  renderMode: number
  clip: Rect | null
}

/** An opaque-ish painted rectangle (fill, image or shading) in user space. */
export type PaintRect = Rect & {
  color: Rgb | null
  alpha: number
  seq: number
}

export type OperatorAnalysis = { shows: ShowEvent[]; paints: PaintRect[] }

// ---------------------------------------------------------------------------
// Hidden-text filtering via the pdf.js operator list (audit C3).
//
// getTextContent() reports every glyph in the content stream, including
// white-on-white text, render-mode-3 (invisible) text, fully transparent
// text and text later covered by an opaque box — the classic fake-redaction
// leak. The operator list does carry colour, alpha and render mode per
// text-showing operation, plus the filled/image rectangles painted around
// it, so we replay it and drop items a reader could not see. This errs on
// the side of excluding: near-background colours and mostly-transparent
// text are dropped even though a determined reader might faintly see them.
// ---------------------------------------------------------------------------

type Matrix = [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

/** outer ∘ inner (apply inner first), pdf.js [a b c d e f] convention. */
function compose(outer: Matrix, inner: Matrix): Matrix {
  return [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
  ]
}

function rectThrough(m: Matrix, r: Rect): Rect {
  const pts = [
    applyMatrix(m, r.x0, r.y0),
    applyMatrix(m, r.x1, r.y0),
    applyMatrix(m, r.x0, r.y1),
    applyMatrix(m, r.x1, r.y1),
  ]
  return {
    x0: Math.min(...pts.map((p) => p[0])),
    y0: Math.min(...pts.map((p) => p[1])),
    x1: Math.max(...pts.map((p) => p[0])),
    y1: Math.max(...pts.map((p) => p[1])),
  }
}

function intersect(a: Rect | null, b: Rect): Rect {
  if (!a) return b
  return {
    x0: Math.max(a.x0, b.x0),
    y0: Math.max(a.y0, b.y0),
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
  }
}

function covers(r: Rect, x: number, y: number, pad = 0): boolean {
  return x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad
}

function numbers(args: unknown): number[] {
  if (Array.isArray(args)) return args.flatMap((a) => numbers(a))
  if (typeof args === 'number') return [args]
  if (args && typeof args === 'object') {
    return Object.values(args as Record<string, unknown>).flatMap((a) => numbers(a))
  }
  return []
}

function unionRect(a: Rect, b: Rect): Rect {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  }
}

/**
 * Bounding box of a pdf.js constructPath, from its own coordinates.
 *
 * args is [pathOps, coords, minMax], but pdf.js only folds moveTo/lineTo/
 * rectangle endpoints into minMax — curveTo segments contribute nothing.
 * An ellipse (moveTo + four curveTo, as pdf-lib's drawEllipse emits) thus
 * arrived with a degenerate point as its box, so its fill was never
 * credited as the background under its white label and the label was
 * dropped as white-on-white. Recompute the box from the path itself,
 * using each cubic's true extrema rather than its control points: the
 * control-point box can extend well past the painted curve, and crediting
 * that larger area as background could reveal white-on-white text that
 * merely sits near a curved shape.
 */
function constructPathBox(args: unknown, ops: Record<string, number>): Rect | null {
  if (!Array.isArray(args)) return null
  const pathOps = numbers(args[0])
  const coords = numbers(args[1])
  const minMax = numbers(args[2])
  // pdf.js DrawOPS codes, read from the table when present.
  const MOVE = ops.moveTo ?? 13
  const LINE = ops.lineTo ?? 14
  const CURVE = ops.curveTo ?? 15
  const CURVE2 = ops.curveTo2 ?? 16
  const CURVE3 = ops.curveTo3 ?? 17
  const CLOSE = ops.closePath ?? 18
  const RECT = ops.rectangle ?? 19

  let box: Rect | null = null
  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    box = box ? unionRect(box, { x0: x, y0: y, x1: x, y1: y }) : { x0: x, y0: y, x1: x, y1: y }
  }
  const includeCubic = (p: [number, number][]) => {
    include(p[0][0], p[0][1])
    include(p[3][0], p[3][1])
    for (let axis = 0; axis < 2; axis++) {
      const [v0, v1, v2, v3] = p.map((pt) => pt[axis])
      // Derivative of the cubic in this axis: 3A t^2 + 2B t + C.
      const a = 3 * (-v0 + 3 * v1 - 3 * v2 + v3)
      const b = 2 * (3 * v0 - 6 * v1 + 3 * v2)
      const c = -3 * v0 + 3 * v1
      const roots: number[] = []
      if (Math.abs(a) < 1e-12) {
        if (Math.abs(b) > 1e-12) roots.push(-c / b)
      } else {
        const disc = b * b - 4 * a * c
        if (disc >= 0) {
          roots.push((-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a))
        }
      }
      for (const t of roots) {
        if (t <= 0 || t >= 1) continue
        const u = 1 - t
        const at = (axis2: number) =>
          u * u * u * p[0][axis2] +
          3 * u * u * t * p[1][axis2] +
          3 * u * t * t * p[2][axis2] +
          t * t * t * p[3][axis2]
        include(at(0), at(1))
      }
    }
  }

  let i = 0
  let current: [number, number] = [0, 0]
  let subpathStart: [number, number] = [0, 0]
  const take = (n: number): number[] | null => {
    if (i + n > coords.length) return null
    const out = coords.slice(i, i + n)
    i += n
    return out
  }
  for (const op of pathOps) {
    if (op === MOVE || op === LINE) {
      const v = take(2)
      if (!v) break
      current = [v[0], v[1]]
      if (op === MOVE) subpathStart = current
      include(v[0], v[1])
    } else if (op === CURVE || op === CURVE2 || op === CURVE3) {
      const v = take(op === CURVE ? 6 : 4)
      if (!v) break
      // curveTo2's first control point is the current point; curveTo3's
      // second control point is the endpoint (PDF v/y operators).
      const p: [number, number][] =
        op === CURVE
          ? [current, [v[0], v[1]], [v[2], v[3]], [v[4], v[5]]]
          : op === CURVE2
            ? [current, current, [v[0], v[1]], [v[2], v[3]]]
            : [current, [v[0], v[1]], [v[2], v[3]], [v[2], v[3]]]
      includeCubic(p)
      current = p[3]
    } else if (op === CLOSE) {
      current = subpathStart
      include(current[0], current[1])
    } else if (op === RECT) {
      const v = take(4)
      if (!v) break
      include(v[0], v[1])
      include(v[0] + v[2], v[1] + v[3])
      current = [v[0], v[1]]
      subpathStart = current
    } else {
      // Unknown path op: its coordinate count is unknowable, so stop and
      // fall back on whatever was parsed plus pdf.js's own minMax below.
      break
    }
  }
  if (minMax.length >= 4 && minMax.slice(0, 4).every(Number.isFinite)) {
    const mm: Rect = {
      x0: Math.min(minMax[0], minMax[2]),
      y0: Math.min(minMax[1], minMax[3]),
      x1: Math.max(minMax[0], minMax[2]),
      y1: Math.max(minMax[1], minMax[3]),
    }
    box = box ? unionRect(box, mm) : mm
  }
  return box
}

function colorFromComponents(comps: number[], space: string | null): Rgb | null {
  if (comps.length === 1 || space === 'DeviceGray') {
    const g = comps[0] ?? 0
    return [g, g, g]
  }
  if (comps.length === 3) return [comps[0], comps[1], comps[2]]
  if (comps.length === 4) {
    const [c, m, y, k] = comps
    return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]
  }
  return null
}

type GState = {
  fillColor: Rgb | null
  strokeColor: Rgb | null
  fillSpace: string | null
  strokeSpace: string | null
  fillAlpha: number
  strokeAlpha: number
  renderMode: number
  ctm: Matrix
  clip: Rect | null
}

/**
 * Replay a pdf.js operator list, recording each text-showing operation with
 * its painting state and every filled/image rectangle. `ops` is pdf.js's OPS
 * table (passed in so this stays a pure, testable function).
 */
export function analyzeOperators(
  fnArray: number[],
  argsArray: unknown[],
  ops: Record<string, number>,
): OperatorAnalysis {
  const shows: ShowEvent[] = []
  const paints: PaintRect[] = []
  const initial: GState = {
    fillColor: [0, 0, 0],
    strokeColor: [0, 0, 0],
    fillSpace: null,
    strokeSpace: null,
    fillAlpha: 1,
    strokeAlpha: 1,
    renderMode: 0,
    ctm: IDENTITY,
    clip: null,
  }
  let state: GState = { ...initial }
  const stack: GState[] = []
  let pathBox: Rect | null = null
  let seq = 0

  const glyphText = (args: unknown): string => {
    const glyphs = Array.isArray(args) ? args[0] : null
    if (!Array.isArray(glyphs)) return ''
    let out = ''
    for (const g of glyphs) {
      if (typeof g === 'string') out += g
      else if (g && typeof g === 'object' && typeof (g as { unicode?: unknown }).unicode === 'string') {
        out += (g as { unicode: string }).unicode
      }
    }
    return out
  }

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]
    const args = argsArray[i]
    seq++
    if (fn === ops.save) {
      stack.push({ ...state })
    } else if (fn === ops.restore) {
      state = stack.pop() ?? { ...initial }
    } else if (fn === ops.transform) {
      const m = numbers(args)
      if (m.length >= 6) state.ctm = compose(state.ctm, m.slice(0, 6) as Matrix)
    } else if (fn === ops.paintFormXObjectBegin) {
      stack.push({ ...state })
      const m = numbers(args)
      if (m.length >= 6) state.ctm = compose(state.ctm, m.slice(0, 6) as Matrix)
    } else if (fn === ops.paintFormXObjectEnd) {
      state = stack.pop() ?? { ...initial }
    } else if (fn === ops.setGState) {
      // args: [[["ca", 0], ["CA", 1], ...]]
      const entries = Array.isArray(args) && Array.isArray(args[0]) ? args[0] : []
      for (const entry of entries as unknown[]) {
        if (!Array.isArray(entry)) continue
        const [key, value] = entry as [string, unknown]
        if (key === 'ca' && typeof value === 'number') state.fillAlpha = value
        if (key === 'CA' && typeof value === 'number') state.strokeAlpha = value
      }
    } else if (fn === ops.setTextRenderingMode) {
      const mode = numbers(args)[0]
      if (typeof mode === 'number') state.renderMode = mode
    } else if (fn === ops.setFillColorSpace || fn === ops.setStrokeColorSpace) {
      const name = Array.isArray(args) && typeof args[0] === 'string' ? args[0] : null
      if (fn === ops.setFillColorSpace) state.fillSpace = name
      else state.strokeSpace = name
    } else if (fn === ops.setFillRGBColor || fn === ops.setStrokeRGBColor) {
      // pdf.js reports these components on a 0-255 scale.
      const c = numbers(args).slice(0, 3).map((v) => v / 255) as Rgb
      if (c.length === 3) {
        if (fn === ops.setFillRGBColor) state.fillColor = c
        else state.strokeColor = c
      }
    } else if (fn === ops.setFillGray || fn === ops.setStrokeGray) {
      const g = numbers(args)[0] ?? 0
      if (fn === ops.setFillGray) state.fillColor = [g, g, g]
      else state.strokeColor = [g, g, g]
    } else if (fn === ops.setFillCMYKColor || fn === ops.setStrokeCMYKColor) {
      const c = colorFromComponents(numbers(args).slice(0, 4), 'DeviceCMYK')
      if (fn === ops.setFillCMYKColor) state.fillColor = c
      else state.strokeColor = c
    } else if (fn === ops.setFillColor || fn === ops.setFillColorN) {
      state.fillColor = colorFromComponents(numbers(args), state.fillSpace)
    } else if (fn === ops.setStrokeColor || fn === ops.setStrokeColorN) {
      state.strokeColor = colorFromComponents(numbers(args), state.strokeSpace)
    } else if (fn === ops.setFillTransparent) {
      state.fillColor = null
    } else if (fn === ops.setStrokeTransparent) {
      state.strokeColor = null
    } else if (fn === ops.constructPath) {
      // args: [pathOps, coords, minMax]. minMax ignores curve segments
      // (see constructPathBox), so the box is recomputed from the path.
      // Consecutive path construction before a painting operator is one
      // current path in PDF (it also survives q/Q, which is how pdf-lib
      // emits an ellipse: q, curves, Q, fill), so union rather than replace.
      const box = constructPathBox(args, ops)
      if (box) {
        const through = rectThrough(state.ctm, box)
        pathBox = pathBox ? unionRect(pathBox, through) : through
      }
    } else if (fn === ops.endPath) {
      pathBox = null
    } else if (fn === ops.clip || fn === ops.eoClip) {
      if (pathBox) state.clip = intersect(state.clip, pathBox)
    } else if (
      fn === ops.fill ||
      fn === ops.eoFill ||
      fn === ops.fillStroke ||
      fn === ops.eoFillStroke ||
      fn === ops.closeFillStroke ||
      fn === ops.closeEOFillStroke
    ) {
      if (pathBox) {
        paints.push({ ...pathBox, color: state.fillColor, alpha: state.fillAlpha, seq })
      }
      pathBox = null
    } else if (fn === ops.stroke || fn === ops.closeStroke) {
      pathBox = null
    } else if (
      fn === ops.paintImageXObject ||
      fn === ops.paintInlineImageXObject ||
      fn === ops.paintImageXObjectRepeat ||
      fn === ops.paintImageMaskXObject
    ) {
      // Images are painted into the unit square under the CTM. Colour is
      // unknown (a photo), but an opaque image still occludes text under it
      // and makes the background unknowable for text over it.
      const box = rectThrough(state.ctm, { x0: 0, y0: 0, x1: 1, y1: 1 })
      paints.push({ ...box, color: null, alpha: state.fillAlpha, seq })
    } else if (fn === ops.shadingFill) {
      if (state.clip) paints.push({ ...state.clip, color: null, alpha: state.fillAlpha, seq })
    } else if (fn === ops.showText || fn === ops.showSpacedText) {
      shows.push({
        text: glyphText(args),
        seq,
        fillColor: state.fillColor,
        strokeColor: state.strokeColor,
        fillAlpha: state.fillAlpha,
        strokeAlpha: state.strokeAlpha,
        renderMode: state.renderMode,
        clip: state.clip,
      })
    }
  }
  return { shows, paints }
}

function itemCentre(item: RawTextItem): { x: number; y: number; size: number } {
  const t = item.transform ?? [1, 0, 0, 1, 0, 0]
  const size = Math.hypot(t[2], t[3]) || item.height || 10
  const dirLen = Math.hypot(t[0], t[1]) || 1
  const dx = t[0] / dirLen
  const dy = t[1] / dirLen
  const w = item.width ?? 0
  // Centre of the glyph box: half the advance along the text direction,
  // a quarter em above the baseline perpendicular to it.
  return {
    x: t[4] + dx * (w / 2) - dy * size * 0.25,
    y: t[5] + dy * (w / 2) + dx * size * 0.25,
    size,
  }
}

function showIsVisible(show: ShowEvent, paints: PaintRect[], cx: number, cy: number): boolean {
  // Render mode 3 paints nothing; 7 only adds to the clip path.
  if (show.renderMode === 3 || show.renderMode === 7) return false
  const strokeOnly = show.renderMode === 1 || show.renderMode === 5
  const color = strokeOnly ? show.strokeColor : show.fillColor
  const alpha = strokeOnly ? show.strokeAlpha : show.fillAlpha
  if (alpha <= 0.05) return false
  if (show.clip && !covers(show.clip, cx, cy, 1)) return false
  // Later opaque paint over the glyph centre occludes it (black-box
  // "redaction", a covering image, a white patch, ...).
  for (const p of paints) {
    if (p.seq > show.seq && p.alpha >= 0.95 && covers(p, cx, cy)) return false
  }
  if (!color) return true // pattern/unknown colour: cannot call it hidden
  // Background = topmost opaque paint under the text, else the white page.
  let bg: Rgb | null = [1, 1, 1]
  for (const p of paints) {
    if (p.seq < show.seq && p.alpha >= 0.95 && covers(p, cx, cy)) bg = p.color
  }
  if (!bg) return true // text over a photo/shading: background unknowable
  const eff = color.map((c, i) => alpha * c + (1 - alpha) * bg![i])
  const maxDiff = Math.max(...eff.map((c, i) => Math.abs(c - bg![i])))
  return maxDiff > 0.05
}

/**
 * Drop text items a reader could not see, matching items to text-showing
 * operations in stream order. Items that cannot be matched (operator list
 * and text content disagree) are kept — failing open on fidelity, while
 * every item we can attribute to an invisible operation is excluded.
 */
export function filterHiddenItems(items: RawTextItem[], analysis: OperatorAnalysis): RawTextItem[] {
  const norm = (s: string) => s.replace(/\s+/g, '')
  const queue = analysis.shows.map((show) => ({ show, rest: norm(show.text) }))
  const out: RawTextItem[] = []

  for (const item of items) {
    if (typeof item.str !== 'string' || !item.str.trim()) continue
    let need = norm(item.str)
    const matched: ShowEvent[] = []
    // Consume shows until the item text is accounted for; an item may merge
    // several shows or be one fragment of a show.
    while (need && queue.length) {
      const head = queue[0]
      if (!head.rest) {
        queue.shift()
        continue
      }
      if (head.rest.startsWith(need)) {
        matched.push(head.show)
        head.rest = head.rest.slice(need.length)
        need = ''
      } else if (need.startsWith(head.rest)) {
        matched.push(head.show)
        need = need.slice(head.rest.length)
        queue.shift()
      } else {
        break
      }
    }
    if (need && matched.length === 0) {
      // Out of sync: resynchronise on a near-future show with this text.
      const idx = queue.findIndex((q, i) => i < 8 && q.rest.startsWith(norm(item.str!)))
      if (idx >= 0) {
        queue.splice(0, idx)
        const head = queue[0]
        matched.push(head.show)
        head.rest = head.rest.slice(norm(item.str).length)
        need = ''
      }
    }
    if (need) {
      out.push(item) // unattributable: keep
      continue
    }
    const { x, y } = itemCentre(item)
    if (matched.every((show) => showIsVisible(show, analysis.paints, x, y))) out.push(item)
  }
  return out
}

// ---------------------------------------------------------------------------
// Line building (audit C5).
//
// Items on one baseline used to be joined with '' regardless of the gap, so
// "Hel"+"lo"+"World" became "HelloWorld" and left/right columns on the same
// baseline interleaved row by row. Now: a space is inserted when the
// horizontal gap exceeds ~0.15x the font size, rows split into segments at
// large gaps, and when the split position is consistent across rows the
// segments are ordered column by column.
// ---------------------------------------------------------------------------

type Segment = {
  items: { x: number; right: number; text: string; size: number; bold: boolean; italic: boolean }[]
  x: number
  right: number
  y: number
  size: number
}

function segmentText(seg: Segment): string {
  const sorted = [...seg.items].sort((a, b) => a.x - b.x)
  let text = ''
  let prevRight: number | null = null
  let prevSize = seg.size
  for (const item of sorted) {
    if (prevRight !== null) {
      const gap = item.x - prevRight
      if (gap > Math.max(prevSize, item.size) * 0.15 && !/\s$/.test(text) && !/^\s/.test(item.text)) {
        text += ' '
      }
    }
    text += item.text
    prevRight = Math.max(prevRight ?? item.right, item.right)
    prevSize = item.size
  }
  return normalizeExtractedText(text).replace(/\s+/g, ' ').trim()
}

/** Group raw pdf.js items into visual lines, in reading order. */
export function buildLines(
  items: RawTextItem[],
  page: number,
  styles?: Record<string, { fontFamily?: string }>,
): TextLine[] {
  type Bucket = { y: number; size: number; items: Segment['items'] }
  const buckets: Bucket[] = []
  for (const item of items) {
    if (typeof item.str !== 'string' || !item.str.trim() || !item.transform) continue
    const size = Math.hypot(item.transform[2], item.transform[3]) || item.height || 10
    const x = item.transform[4]
    const y = item.transform[5]
    const bucket = buckets.find((b) => Math.abs(b.y - y) <= Math.max(1.5, size * 0.5))
    // pdf.js fontName is an internal id ("g_d1_f1"); the real family, when
    // available, is in the text content's styles dictionary.
    const family = `${item.fontName ?? ''} ${styles?.[item.fontName ?? '']?.fontFamily ?? ''}`
    const entry = {
      x,
      right: x + (item.width ?? 0),
      text: item.str,
      size,
      bold: /bold|heavy|black/i.test(family),
      italic: /italic|oblique/i.test(family),
    }
    if (bucket) {
      bucket.items.push(entry)
      bucket.size = Math.max(bucket.size, size)
    } else {
      buckets.push({ y, size, items: [entry] })
    }
  }

  // Split each row at large horizontal gaps (column gutters, table cells).
  const rows: Segment[][] = buckets
    .sort((a, b) => b.y - a.y)
    .map((bucket) => {
      const sorted = [...bucket.items].sort((a, b) => a.x - b.x)
      const segments: Segment[] = []
      for (const item of sorted) {
        const prev = segments[segments.length - 1]
        const gap = prev ? item.x - prev.right : Infinity
        if (prev && gap <= Math.max(18, bucket.size * 1.6)) {
          prev.items.push(item)
          prev.right = Math.max(prev.right, item.right)
        } else {
          segments.push({ items: [item], x: item.x, right: item.right, y: bucket.y, size: bucket.size })
        }
      }
      return segments
    })

  // A consistent split position across rows means two columns: order all of
  // the left column before the right instead of interleaving row by row.
  // Only wide segments count as prose columns; a label/value form row split
  // at the same place on every row is not two columns of text.
  const boundaries: number[] = []
  for (const row of rows) {
    for (let i = 1; i < row.length; i++) {
      const leftWidth = row[i - 1].right - row[i - 1].x
      const rightWidth = row[i].right - row[i].x
      if (leftWidth >= 60 && rightWidth >= 60) boundaries.push((row[i - 1].right + row[i].x) / 2)
    }
  }
  let gutter: number | null = null
  if (boundaries.length >= 2) {
    let best: number[] = []
    for (const b of boundaries) {
      const cluster = boundaries.filter((o) => Math.abs(o - b) <= 36)
      if (cluster.length > best.length) best = cluster
    }
    if (best.length >= 2 && best.length >= boundaries.length * 0.5) {
      gutter = best.reduce((sum, b) => sum + b, 0) / best.length
    }
  }

  const lines: (TextLine & { column: number })[] = []
  for (const row of rows) {
    for (const seg of row) {
      const text = segmentText(seg)
      if (!text) continue
      // Dominant size = the size carrying the most characters, so a drop cap
      // or inline numeral does not promote the whole line to a heading.
      const sizeCounts = new Map<number, number>()
      for (const item of seg.items) {
        sizeCounts.set(item.size, (sizeCounts.get(item.size) ?? 0) + item.text.length)
      }
      let size = seg.size
      let bestCount = -1
      for (const [s, n] of sizeCounts) {
        if (n > bestCount) {
          bestCount = n
          size = s
        }
      }
      const column = gutter !== null && seg.x >= gutter ? 1 : 0
      lines.push({
        page,
        text,
        size: Number(size.toFixed(1)),
        x: Number(seg.x.toFixed(1)),
        y: Number(seg.y.toFixed(1)),
        width: Number((seg.right - seg.x).toFixed(1)),
        bold: seg.items.every((i) => i.bold) && seg.items.length > 0,
        italic: seg.items.every((i) => i.italic) && seg.items.length > 0,
        column,
      })
    }
  }

  lines.sort((a, b) => a.column - b.column || b.y - a.y || a.x - b.x)
  // Only tag columns when a gutter was actually detected.
  return gutter === null ? lines.map(({ column: _column, ...line }) => line) : lines
}

/**
 * Groups a page's text items into visual lines by their baseline, keeping the
 * font size and horizontal extent. pdf.js hands back per-run items, so runs on
 * the same baseline have to be stitched back into lines before anything can
 * treat the page as text. Hidden text (white-on-white, invisible render
 * mode, transparent, covered) is excluded via the operator list.
 */
export async function extractPdfText(
  file: File,
  options: { onProgress?: (message: string) => void; signal?: AbortSignal } = {},
): Promise<PdfText> {
  const doc = await loadPdfJs(await readBytes(file))
  const pages: PageText[] = []
  let totalChars = 0
  let annotationCount = 0
  let suspiciousChars = 0

  try {
  for (let p = 1; p <= doc.numPages; p++) {
    if (options.signal?.aborted) throw new Error('Cancelled.')
    options.onProgress?.(`Extracting text from page ${p} / ${doc.numPages}...`)
    const page = await doc.getPage(p)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    let items = content.items as RawTextItem[]
    try {
      const { OPS } = await import('pdfjs-dist')
      const operators = await page.getOperatorList()
      items = filterHiddenItems(
        items,
        analyzeOperators(operators.fnArray, operators.argsArray, OPS as Record<string, number>),
      )
    } catch {
      // Operator analysis is best-effort; extraction still proceeds.
    }
    const lines = buildLines(items, p, content.styles as Record<string, { fontFamily?: string }>)
    // Link annotations attach to the lines they cover; other visible
    // annotations are counted for disclosure instead of silently lost.
    try {
      const annots = (await page.getAnnotations()) as {
        subtype?: string
        url?: string
        rect?: number[]
        annotationFlags?: number
      }[]
      for (const annot of annots) {
        if (annot.subtype === 'Link' && annot.url && /^(https?:|mailto:)/i.test(annot.url) && annot.rect) {
          const [x0, y0, x1, y1] = annot.rect
          for (const line of lines) {
            const cx = line.x + line.width / 2
            if (cx >= Math.min(x0, x1) - 1 && cx <= Math.max(x0, x1) + 1 && line.y >= Math.min(y0, y1) - 2 && line.y <= Math.max(y0, y1) + 2) {
              line.link = annot.url
            }
          }
        } else if (annot.subtype && annot.subtype !== 'Link' && annot.subtype !== 'Widget' && annot.subtype !== 'Popup') {
          const flags = annot.annotationFlags ?? 0
          if (!(flags & 2) && !(flags & 32)) annotationCount++
        }
      }
    } catch {
      // annotation extraction is best-effort
    }
    suspiciousChars += lines.reduce((sum, l) => sum + countSuspiciousChars(l.text), 0)
    pages.push({ page: p, width: viewport.width, height: viewport.height, lines })
    page.cleanup()
  }
  } finally {
    // Release the pdf.js document/worker instead of holding every page's
    // operator list for the life of the tab (audit M1).
    await doc.destroy().catch(() => {})
  }

  const strippedHeaders = stripRepeatedHeadersFooters(pages)
  for (const page of pages) totalChars += page.lines.reduce((sum, l) => sum + l.text.length, 0)
  return {
    pages,
    totalChars,
    hasText: totalChars > 0,
    emptyPages: pages.filter((pg) => pg.lines.length === 0).length,
    strippedHeaders: strippedHeaders || undefined,
    annotationCount: annotationCount || undefined,
    suspiciousChars: suspiciousChars || undefined,
  }
}

/**
 * Remove running headers/footers repeated in the top/bottom band on at
 * least half the pages (page numbers normalised), so they do not repeat as
 * body text. Returns lines removed; single-page documents are untouched.
 */
export function stripRepeatedHeadersFooters(pages: PageText[]): number {
  if (pages.length < 2) return 0
  const norm = (t: string) => t.trim().replace(/\d+/g, '#').toLowerCase()
  const counts = new Map<string, number>()
  for (const page of pages) {
    const seen = new Set<string>()
    for (const line of page.lines) {
      // pdf.js y is bottom-up: header near height, footer near 0.
      const band = line.y > page.height * 0.91 ? 't' : line.y < page.height * 0.09 ? 'b' : null
      if (!band || line.text.trim().length > 90) continue
      const key = `${band}:${norm(line.text)}`
      if (!seen.has(key)) { seen.add(key); counts.set(key, (counts.get(key) ?? 0) + 1) }
    }
  }
  const repeated = new Set(
    [...counts.entries()].filter(([, n]) => n >= Math.max(2, Math.ceil(pages.length / 2))).map(([k]) => k),
  )
  if (!repeated.size) return 0
  let removed = 0
  for (const page of pages) {
    const before = page.lines.length
    page.lines = page.lines.filter((line) => {
      const band = line.y > page.height * 0.91 ? 't' : line.y < page.height * 0.09 ? 'b' : null
      if (!band) return true
      return !repeated.has(`${band}:${norm(line.text)}`)
    })
    removed += before - page.lines.length
  }
  return removed
}

/**
 * Plain-text rendering in reading order (columns, gaps and paragraphs from
 * buildLines/toParagraphLines), with page headers. Used by PDF-to-Text so
 * it is not worse than the Markdown path on the same file.
 */
export function pdfTextToPlainText(text: PdfText): string {
  const body = bodyFontSize(text)
  const parts = text.pages.map((page) => {
    const paragraphs = toParagraphLines(page.lines, body).map((group) =>
      group
        .map((l) => l.text)
        .reduce((acc, line, i) => {
          if (i === 0) return line
          if (acc.endsWith('-') && /^[a-z]/.test(line)) return acc.slice(0, -1) + line
          return `${acc} ${line}`
        }, ''),
    )
    return `--- Page ${page.page} ---\n${paragraphs.join('\n\n')}`.trimEnd()
  })
  return parts.join('\n\n') + '\n'
}

/** Heuristic: a line that is short, big and not ending in punctuation is a heading. */
export function isHeading(line: TextLine, bodySize: number): boolean {
  // A long line is a paragraph however large it is set (large-print body
  // text used to become a heading at 1.35x regardless of length).
  if (line.text.length > 140) return false
  if (line.size >= bodySize * 1.35) return !(line.text.length > 70 && /[.!?]$/.test(line.text))
  return line.size >= bodySize * 1.15 && line.text.length < 70 && !/[.,;:]$/.test(line.text)
}

/** Most common font size across the document, used as the body reference. */
export function bodyFontSize(text: PdfText): number {
  const counts = new Map<number, number>()
  for (const page of text.pages) {
    for (const line of page.lines) {
      counts.set(line.size, (counts.get(line.size) ?? 0) + line.text.length)
    }
  }
  let best = 10
  let bestCount = -1
  for (const [size, count] of counts) {
    if (count > bestCount) {
      bestCount = count
      best = size
    }
  }
  return best
}

/**
 * Joins wrapped lines into paragraphs (as line objects, so callers can use
 * each paragraph's actual font sizes): a new paragraph starts on a gap,
 * indent, heading or column change.
 */
export function toParagraphLines(lines: TextLine[], bodySize: number): TextLine[][] {
  const paragraphs: TextLine[][] = []
  let current: TextLine[] = []
  let previous: TextLine | null = null
  const listOrCaption = (text: string) =>
    /^\s*(?:[\u2022\u00b7\u25aa\u25e6\u2023\u2219*]|\d{1,3}[.)])\s+/.test(text) ||
    /^\s*(?:figure|fig\.|table|chart|plate)\s+\d+\s*[:.]/i.test(text)

  for (const line of lines) {
    const heading = isHeading(line, bodySize)
    const gap = previous ? previous.y - line.y : 0
    // Indent split judged against the paragraph's own measure, not a fixed
    // character count: an indented line after a short last line starts a
    // new paragraph, but an indented continuation after a full-width line
    // (previous line nearly as wide as the widest in the paragraph) does not.
    const measure = current.length ? Math.max(...current.map((l) => l.width)) : 0
    const previousShort = previous !== null && measure > 0 && previous.width < measure * 0.82
    const indentSplit =
      previous !== null &&
      current.length > 0 &&
      !listOrCaption(previous.text) &&
      Math.abs(line.x - current[0].x) > 6 &&
      previousShort
    const newParagraph =
      heading ||
      listOrCaption(line.text) ||
      !previous ||
      (line.column ?? 0) !== (previous.column ?? 0) ||
      gap < -line.size || // reading order reset (new column/region)
      Math.abs(gap) <= Math.max(1.5, line.size * 0.5) || // same-baseline segment (column/cell)
      gap > line.size * 1.9 ||
      indentSplit

    if (newParagraph && current.length) {
      paragraphs.push(current)
      current = []
    }
    current.push(line)
    if (heading) {
      paragraphs.push(current)
      current = []
      previous = line
      continue
    }
    previous = line
  }
  if (current.length) paragraphs.push(current)
  return paragraphs
}

/** Joins wrapped lines into paragraphs: a new paragraph starts on a gap, indent or heading. */
export function toParagraphs(lines: TextLine[], bodySize: number): string[][] {
  return toParagraphLines(lines, bodySize).map((group) => group.map((l) => l.text))
}
