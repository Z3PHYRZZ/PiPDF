/**
 * PDF object extraction via mupdf-wasm.
 *
 * Produces a structured, style-complete model of each page: text lines broken
 * into spans (font, size, colour, bold, italic), embedded image blocks with
 * PNG bytes, and page geometry. No layout decisions are made here.
 */
import type { Font, Page, PDFPage, PDFObject } from 'mupdf'
import type { EmbeddedFont, FillRect, ImageBlock, PageModel, Rgb, Span, SpanStyle, StrokeSegment, TextLine } from './types'
import { countSuspiciousChars, normalizeExtractedText } from '../textNormalize'

const STEXT_OPTIONS = 'preserve-whitespace,preserve-spans,preserve-images'

/** Normalize a PDF font name like "BCDEEE+TimesNewRomanPS-BoldMT" to "Times New Roman". */
export function normalizeFontFamily(name: string): string {
  const rawBase = (name.split('+').pop() ?? name).trim()
  // Style suffixes arrive as "-Bold", ",Bold" (the spelling Word itself
  // writes), ":Bold" or glued CamelCase ("ArialBold"). Drop only the style
  // words; the rest of a hyphenated family is part of the name, so
  // "MS-Gothic" is "MS Gothic", not "MS".
  const styleWord = /^(bold|italic|oblique|regular|roman|book|medium|light|thin|heavy|black|semibold|demibold|condensed|narrow|mt|ps|psmt)$/i
  const firstSegment = rawBase.split(/[-,:]/)[0].replace(/\s+/g, '')
  const firstKnown: Record<string, string> = {
    TimesNewRomanPSMT: 'Times New Roman',
    TimesNewRomanPS: 'Times New Roman',
    TimesNewRoman: 'Times New Roman',
  }
  if (firstKnown[firstSegment]) return firstKnown[firstSegment]
  const parts = rawBase
    .split(/[-,:]/)
    .map((part) => part.trim())
    .filter((part) => part && !styleWord.test(part))
  let base = (parts.length ? parts.join(' ') : rawBase).replace(/\s+/g, ' ')
  // Strip common PostScript / platform suffixes (e.g. "TimesNewRomanPSMT").
  if (base.length > 3 && /PSMT$/i.test(base)) base = base.slice(0, -4)
  else if (base.length > 3 && /PS$/i.test(base) && !/\s/.test(base)) base = base.slice(0, -2)
  // Known families, keyed by compact (space-free) spelling. CJK families
  // must not be CamelCase-split into invented names ("Sim Sun").
  const known: Record<string, string> = {
    TimesNewRoman: 'Times New Roman',
    Times: 'Times New Roman',
    Helvetica: 'Arial',
    HelveticaNeue: 'Helvetica Neue',
    ArialMT: 'Arial',
    Arial: 'Arial',
    Calibri: 'Calibri',
    Cambria: 'Cambria',
    Georgia: 'Georgia',
    Verdana: 'Verdana',
    Tahoma: 'Tahoma',
    Courier: 'Courier New',
    CourierNew: 'Courier New',
    Symbol: 'Symbol',
    Wingdings: 'Wingdings',
    Garamond: 'Garamond',
    Consolas: 'Consolas',
    SegoeUI: 'Segoe UI',
    LiberationSans: 'Liberation Sans',
    LiberationSerif: 'Liberation Serif',
    MSGothic: 'MS Gothic',
    MSPGothic: 'MS PGothic',
    MSMincho: 'MS Mincho',
    SimSun: 'SimSun',
    SimHei: 'SimHei',
    MicrosoftYaHei: 'Microsoft YaHei',
    MicrosoftJhengHei: 'Microsoft JhengHei',
    PingFangSC: 'PingFang SC',
    PingFangTC: 'PingFang TC',
    NotoSansCJKSC: 'Noto Sans CJK SC',
    NotoSansCJKJP: 'Noto Sans CJK JP',
    NotoSerifCJKSC: 'Noto Serif CJK SC',
    SourceHanSans: 'Source Han Sans',
    MalgunGothic: 'Malgun Gothic',
    AppleSDGothicNeo: 'Apple SD Gothic Neo',
  }
  const compact = base.replace(/ /g, '')
  if (known[compact]) return known[compact]
  // Split CamelCase font names without breaking acronyms poorly, then drop
  // any glued style words the split exposed ("Arial Bold" -> "Arial").
  const words = base
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(' ')
    .filter((w) => w && !styleWord.test(w))
  const spaced = words.join(' ').trim()
  if (known[spaced.replace(/ /g, '')]) return known[spaced.replace(/ /g, '')]
  return spaced || base
}

/** Resolve a possibly indirect PDFObject value. */
function resolveObj(obj: PDFObject | null | undefined): PDFObject | null {
  if (!obj) return null
  try {
    if (obj.isNull?.()) return null
    if (obj.isIndirect?.()) {
      const r = obj.resolve()
      return r && !r.isNull?.() ? r : null
    }
    return obj
  } catch {
    return null
  }
}

/**
 * Every Font dictionary reachable from a page: page resources, form
 * XObjects (headers, stamps, placed pages) and annotation appearances.
 * Fonts that only live inside those were previously missed, so their runs
 * referenced a family Word could not embed.
 */
function collectFontDicts(page: PDFPage): PDFObject[] {
  const dicts: PDFObject[] = []
  const seen = new Set<string>()
  const visitResources = (res: PDFObject | null, depth: number) => {
    if (!res || depth > 3) return
    const fonts = resolveObj(res.get('Font'))
    if (fonts?.isDictionary?.()) {
      fonts.forEach((rawFont) => {
        const font = resolveObj(rawFont)
        if (!font?.isDictionary?.()) return
        const key = String(rawFont.isIndirect?.() ? rawFont.asIndirect() : dicts.length)
        if (seen.has(key)) return
        seen.add(key)
        dicts.push(font)
      })
    }
    const xobjects = resolveObj(res.get('XObject'))
    if (xobjects?.isDictionary?.()) {
      xobjects.forEach((rawX) => {
        const x = resolveObj(rawX)
        if (x?.isDictionary?.()) visitResources(resolveObj(x.get('Resources')), depth + 1)
      })
    }
  }
  try {
    const pageObj = page.getObject()
    visitResources(resolveObj(pageObj.getInheritable('Resources')), 0)
    const annots = resolveObj(pageObj.get('Annots'))
    if (annots?.isArray?.()) {
      for (let i = 0; i < annots.length; i++) {
        const annot = resolveObj(annots.get(i))
        const ap = resolveObj(annot?.get('AP'))
        const normal = resolveObj(ap?.get('N'))
        if (normal?.isDictionary?.()) visitResources(resolveObj(normal.get('Resources')), 1)
      }
    }
  } catch {
    // unreadable resource tree: return what was found
  }
  return dicts
}

/** Extract embedded font programs from a page's resources. */
export function extractPageFonts(
  page: PDFPage,
  found?: Map<string, EmbeddedFont>,
  warnings?: string[],
): EmbeddedFont[] {
  const out: EmbeddedFont[] = []
  try {
    const fontDicts = collectFontDicts(page)
    if (!fontDicts.length) return out
    fontDicts.forEach((font) => {
      try {
        const baseFont = resolveObj(font.get('BaseFont'))?.asName?.() ?? resolveObj(font.get('Name'))?.asName?.() ?? ''
        const isBold = /bold|heavy|black|semibold|demibold/i.test(baseFont)
        const isItalic = /italic|oblique/i.test(baseFont)
        const family = normalizeFontFamily(baseFont)

        // Type0 fonts keep descriptors on descendant CIDFonts.
        const descendants = resolveObj(font.get('DescendantFonts'))
        const containers: PDFObject[] = [font]
        if (descendants && descendants.isArray?.()) {
          const first = resolveObj(descendants.get(0))
          if (first) containers.push(first)
        }
        let data: Uint8Array | null = null
        for (const c of containers) {
          const fd = resolveObj(c.get('FontDescriptor'))
          if (!fd || !fd.isDictionary?.()) continue
          for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
            const rawStream = fd.get(key)
            if (!rawStream || rawStream.isNull?.()) continue
            // FontFile3 subtypes: Type1C / CIDFontType0C (CFF) are unsupported by Word font embedding.
            if (key === 'FontFile3') {
              const subtype = resolveObj(rawStream.get('Subtype'))?.asName?.() ?? ''
              if (/Type1C|CIDFontType0C/i.test(subtype)) continue
            }
            const bytes = new Uint8Array(rawStream.readStream().asUint8Array())
            if (bytes.length > 64) {
              data = bytes
              break
            }
          }
          if (data) break
        }
        if (!data) return
        // Skip fonts that are not TTF/OTF containers.
        const magic = Array.from(data.slice(0, 4))
        const okMagic =
          (magic[0] === 0 && magic[1] === 1 && magic[2] === 0 && magic[3] === 0) ||
          (magic[0] === 0x4f && magic[1] === 0x54 && magic[2] === 0x54 && magic[3] === 0x4f) ||
          (magic[0] === 0x74 && magic[1] === 0x72 && magic[2] === 0x75 && magic[3] === 0x65)
        if (!okMagic) return
        const key = `${family}|${isBold}|${isItalic}`
        const existing = found?.get(key)
        if (!existing) {
          const rec: EmbeddedFont = { name: family, data, bold: isBold, italic: isItalic }
          found?.set(key, rec)
          out.push(rec)
        } else if (data.length > existing.data.length) {
          existing.data = data
        }
      } catch {
        // One bad font entry must not lose the page, but it is disclosed.
        warnings?.push('One embedded font could not be read; Word will substitute that font.')
      }
    })
  } catch {
    warnings?.push('Embedded-font extraction failed on this page; Word will substitute fonts.')
  }
  return out
}

let mupdfModule: typeof import('mupdf') | null = null

type MatrixTuple = [number, number, number, number, number, number]
type PaintRect = {
  x0: number
  y0: number
  x1: number
  y1: number
  /** null when the colour is unknowable (image, shading) */
  color: Rgb | null
  alpha: number
  seq: number
}
type PaintedGlyph = {
  c: string
  x: number
  y: number
  alpha: number
  seq: number
  /** render-mode-3 (ignoreText): painted nowhere */
  invisible: boolean
}

function applyMatrix(m: MatrixTuple, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function rectThrough(m: MatrixTuple, x0: number, y0: number, x1: number, y1: number): PaintRect {
  const pts = [applyMatrix(m, x0, y0), applyMatrix(m, x1, y0), applyMatrix(m, x0, y1), applyMatrix(m, x1, y1)]
  return {
    x0: Math.min(...pts.map((pt) => pt[0])),
    y0: Math.min(...pts.map((pt) => pt[1])),
    x1: Math.max(...pts.map((pt) => pt[0])),
    y1: Math.max(...pts.map((pt) => pt[1])),
    color: null,
    alpha: 1,
    seq: 0,
  }
}

/**
 * Collect straight horizontal/vertical stroke segments and rectangle fills
 * from the page content, plus the paint-order record needed to decide which
 * glyphs a reader could actually see (audit C3): every glyph the device
 * paints (with alpha; render-mode-3 text arrives as ignoreText) and every
 * filled/image rectangle in painting order, so covered or background-coloured
 * text can be excluded instead of revealed in the DOCX.
 */
function extractStrokesAndFills(
  page: Page,
): {
  strokes: StrokeSegment[]
  fills: FillRect[]
  glyphPaths: number
  glyphs: PaintedGlyph[]
  clipGlyphs: { c: string; x: number; y: number }[]
  paints: PaintRect[]
  warnings: string[]
} {
  const empty = { strokes: [], fills: [], glyphPaths: 0, glyphs: [], clipGlyphs: [], paints: [], warnings: [] }
  const mupdf = mupdfModule
  if (!mupdf) return empty
  const strokes: StrokeSegment[] = []
  const fills: FillRect[] = []
  const glyphs: PaintedGlyph[] = []
  const clipGlyphs: { c: string; x: number; y: number }[] = []
  const paints: PaintRect[] = []
  let glyphPaths = 0
  let seq = 0
  // Transparency-group alpha multiplies everything painted inside it.
  const groupAlphas: number[] = []
  const groupAlpha = () => groupAlphas.reduce((a, b) => a * b, 1)
  // Clip stack (bounding boxes): paint outside the clip cannot occlude or
  // form a background. Structured text already respects clipping for glyphs.
  const clipStack: (PaintRect | null)[] = []
  const currentClip = () => clipStack[clipStack.length - 1] ?? null
  const addPaint = (rect: PaintRect) => {
    const clip = currentClip()
    let r = rect
    if (clip) {
      r = {
        ...rect,
        x0: Math.max(rect.x0, clip.x0),
        y0: Math.max(rect.y0, clip.y0),
        x1: Math.min(rect.x1, clip.x1),
        y1: Math.min(rect.y1, clip.y1),
      }
      if (r.x1 <= r.x0 || r.y1 <= r.y0) return
    }
    // Only rectangles big enough to hide or back a glyph matter; this also
    // keeps vector-outline glyph paths out of the occlusion test.
    if (r.x1 - r.x0 < 8 || r.y1 - r.y0 < 8) return
    paints.push(r)
  }
  const recordGlyphs = (
    text: InstanceType<typeof mupdf.Text>,
    ctm: MatrixTuple,
    alpha: number,
    invisible: boolean,
    intoClip = false,
  ) => {
    const at = ++seq
    text.walk({
      showGlyph(_font, trm, _glyph, unicode) {
        const [x, y] = applyMatrix(ctm, trm[4], trm[5])
        const c = unicode > 0 ? String.fromCodePoint(unicode) : ''
        if (intoClip) clipGlyphs.push({ c, x, y })
        else glyphs.push({ c, x, y, alpha, seq: at, invisible })
      },
    })
  }
  try {
    // Identity matrix keeps device callbacks in PDF user space (origin bottom-left).
    // The structured-text walker uses the same space, so both stay consistent.
    const dev = new mupdf.Device({
      strokePath(
        path: InstanceType<typeof mupdf.Path>,
        stroke: InstanceType<typeof mupdf.StrokeState>,
        ctm: MatrixTuple,
        cs: unknown,
        color: number[],
        alpha: number,
      ) {
        seq++
        const lineWidth = stroke.getLineWidth()
        const strokeColor = toRgb(color, cs)
        const m = ctm
        const effectiveAlpha = (alpha ?? 1) * groupAlpha()
        let cx = 0
        let cy = 0
        let sx = 0
        let sy = 0
        let started = false
        const segment = (px: number, py: number) => {
          if (!started || effectiveAlpha <= 0.05) return
          // Stroke width is in untransformed user space: scale it by the
          // CTM component perpendicular to the segment, or a rule drawn
          // under a 2x transform reports half its real weight (audit M5).
          // Partial alpha blends toward the white page.
          const blend = (c: Rgb): Rgb =>
            effectiveAlpha >= 0.98 ? c : (c.map((v) => effectiveAlpha * v + (1 - effectiveAlpha)) as Rgb)
          if (Math.abs(cy - py) <= 1.0 && Math.abs(cx - px) >= 1.5) {
            strokes.push({
              dir: 'h',
              pos: Number(((cy + py) / 2).toFixed(2)),
              start: Number(Math.min(cx, px).toFixed(2)),
              end: Number(Math.max(cx, px).toFixed(2)),
              width: Number((lineWidth * Math.hypot(m[2], m[3])).toFixed(2)),
              color: blend(strokeColor),
            })
          } else if (Math.abs(cx - px) <= 1.0 && Math.abs(cy - py) >= 1.5) {
            strokes.push({
              dir: 'v',
              pos: Number(((cx + px) / 2).toFixed(2)),
              start: Number(Math.min(cy, py).toFixed(2)),
              end: Number(Math.max(cy, py).toFixed(2)),
              width: Number((lineWidth * Math.hypot(m[0], m[1])).toFixed(2)),
              color: blend(strokeColor),
            })
          }
        }
        const toPage = (x: number, y: number): [number, number] => [
          x * m[0] + y * m[2] + m[4],
          x * m[1] + y * m[3] + m[5],
        ]
        path.walk({
          moveTo(x: number, y: number) {
            ;[cx, cy] = toPage(x, y)
            sx = cx
            sy = cy
            started = true
          },
          lineTo(x: number, y: number) {
            const [px, py] = toPage(x, y)
            segment(px, py)
            cx = px
            cy = py
          },
          curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) {
            // Sample the cubic so straight runs of a rounded-corner border
            // still register; the curved corner itself yields only short
            // diagonal samples, which the h/v test rejects.
            const [ax, ay] = [cx, cy]
            const p1 = toPage(x1, y1)
            const p2 = toPage(x2, y2)
            const p3 = toPage(x3, y3)
            for (let i = 1; i <= 8; i++) {
              const t = i / 8
              const u = 1 - t
              const px = u * u * u * ax + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0]
              const py = u * u * u * ay + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
              segment(px, py)
              cx = px
              cy = py
            }
          },
          closePath() {
            segment(sx, sy)
            cx = sx
            cy = sy
          },
        })
      },
      fillPath(
        path: InstanceType<typeof mupdf.Path>,
        _eo: boolean,
        ctm: MatrixTuple,
        cs: unknown,
        color: number[],
        alpha: number,
      ) {
        seq++
        const m = ctm
        const pts: [number, number][] = []
        const boxPts: [number, number][] = []
        let hasCurve = false
        path.walk({
          moveTo(x: number, y: number) {
            const pt: [number, number] = [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]]
            pts.push(pt)
            boxPts.push(pt)
          },
          lineTo(x: number, y: number) {
            const pt: [number, number] = [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]]
            pts.push(pt)
            boxPts.push(pt)
          },
          curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) {
            hasCurve = true
            for (const [x, y] of [
              [x1, y1],
              [x2, y2],
              [x3, y3],
            ] as [number, number][]) {
              boxPts.push([x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]])
            }
          },
        })
        glyphPaths += pts.length >= 4 ? 1 : 0
        if (boxPts.length < 2) return
        const xs = boxPts.map((pt) => pt[0])
        const ys = boxPts.map((pt) => pt[1])
        const x0 = Math.min(...xs)
        const x1 = Math.max(...xs)
        const y0 = Math.min(...ys)
        const y1 = Math.max(...ys)
        const w = x1 - x0
        const h = y1 - y0
        const fillColor = toRgb(color, cs)
        const effectiveAlpha = alpha * groupAlpha()
        // Every fill is a potential occluder/background, white ones included
        // (a white patch over black text hides it just as a black box does).
        addPaint({ x0, y0, x1, y1, color: fillColor, alpha: effectiveAlpha, seq })
        if (pts.length < 4) return
        if (w < 2 || h < 2) return
        // Only a genuinely rectangular path is a FillRect: a chart wedge or
        // logo blob's bounding box must not become table-cell shading.
        const corners = new Set(pts.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`))
        const rectangular =
          !hasCurve &&
          corners.size <= 4 &&
          pts.every(
            ([x, y]) =>
              (Math.abs(x - x0) <= 1 || Math.abs(x - x1) <= 1) &&
              (Math.abs(y - y0) <= 1 || Math.abs(y - y1) <= 1),
          )
        if (!rectangular) return
        if (effectiveAlpha <= 0.05) return
        // Partial alpha over the white page lightens the shading colour.
        const shaded: Rgb =
          effectiveAlpha >= 0.98
            ? fillColor
            : (fillColor.map((v) => effectiveAlpha * v + (1 - effectiveAlpha)) as Rgb)
        if (shaded[0] > 0.98 && shaded[1] > 0.98 && shaded[2] > 0.98) return
        // Coordinates already include the page CTM (top-left origin).
        fills.push({
          x: Number(x0.toFixed(2)),
          y: Number(y0.toFixed(2)),
          width: Number(w.toFixed(2)),
          height: Number(h.toFixed(2)),
          color: shaded,
        })
      },
      fillText(
        text: InstanceType<typeof mupdf.Text>,
        ctm: MatrixTuple,
        _cs: unknown,
        _color: number[],
        alpha: number,
      ) {
        recordGlyphs(text, ctm, alpha * groupAlpha(), false)
      },
      strokeText(
        text: InstanceType<typeof mupdf.Text>,
        _stroke: InstanceType<typeof mupdf.StrokeState>,
        ctm: MatrixTuple,
        _cs: unknown,
        _color: number[],
        alpha: number,
      ) {
        recordGlyphs(text, ctm, alpha * groupAlpha(), false)
      },
      ignoreText(text: InstanceType<typeof mupdf.Text>, ctm: MatrixTuple) {
        // Render mode 3: the invisible OCR-layer mode. Never reveal it.
        recordGlyphs(text, ctm, 0, true)
      },
      clipText(text: InstanceType<typeof mupdf.Text>, ctm: MatrixTuple) {
        // Clip-only text (render mode 7) paints nothing itself; modes 4-6
        // also fill/stroke, and those glyphs are recorded separately, so a
        // glyph that only ever clips can be dropped.
        recordGlyphs(text, ctm, 0, true, true)
        clipStack.push(currentClip())
      },
      clipStrokeText(text: InstanceType<typeof mupdf.Text>, _stroke: unknown, ctm: MatrixTuple) {
        recordGlyphs(text, ctm, 0, true, true)
        clipStack.push(currentClip())
      },
      clipPath(path: InstanceType<typeof mupdf.Path>, _eo: boolean, ctm: MatrixTuple) {
        seq++
        const pts: [number, number][] = []
        path.walk({
          moveTo(x: number, y: number) {
            pts.push(applyMatrix(ctm, x, y))
          },
          lineTo(x: number, y: number) {
            pts.push(applyMatrix(ctm, x, y))
          },
          curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) {
            pts.push(applyMatrix(ctm, x1, y1), applyMatrix(ctm, x2, y2), applyMatrix(ctm, x3, y3))
          },
        })
        if (!pts.length) {
          clipStack.push(currentClip())
          return
        }
        const box: PaintRect = {
          x0: Math.min(...pts.map((pt) => pt[0])),
          y0: Math.min(...pts.map((pt) => pt[1])),
          x1: Math.max(...pts.map((pt) => pt[0])),
          y1: Math.max(...pts.map((pt) => pt[1])),
          color: null,
          alpha: 1,
          seq,
        }
        const clip = currentClip()
        clipStack.push(
          clip
            ? {
                ...box,
                x0: Math.max(box.x0, clip.x0),
                y0: Math.max(box.y0, clip.y0),
                x1: Math.min(box.x1, clip.x1),
                y1: Math.min(box.y1, clip.y1),
              }
            : box,
        )
      },
      clipStrokePath() {
        clipStack.push(currentClip())
      },
      clipImageMask() {
        clipStack.push(currentClip())
      },
      popClip() {
        clipStack.pop()
      },
      fillImage(_image: InstanceType<typeof mupdf.Image>, ctm: MatrixTuple, alpha: number) {
        seq++
        const box = rectThrough(ctm, 0, 0, 1, 1)
        addPaint({ ...box, color: null, alpha: alpha * groupAlpha(), seq })
      },
      fillImageMask(
        _image: InstanceType<typeof mupdf.Image>,
        ctm: MatrixTuple,
        _cs: unknown,
        color: number[],
        alpha: number,
      ) {
        seq++
        const box = rectThrough(ctm, 0, 0, 1, 1)
        addPaint({ ...box, color: toRgb(color, _cs), alpha: alpha * groupAlpha(), seq })
      },
      fillShade(shade: InstanceType<typeof mupdf.Shade>, _ctm: MatrixTuple, alpha: number) {
        seq++
        try {
          const b = shade.getBounds()
          addPaint({ x0: b[0], y0: b[1], x1: b[2], y1: b[3], color: null, alpha: alpha * groupAlpha(), seq })
        } catch {
          // ignore unreadable shading bounds
        }
      },
      beginGroup(_bbox: unknown, _cs: unknown, _isolated: boolean, _knockout: boolean, _blend: unknown, alpha: number) {
        groupAlphas.push(alpha)
      },
      endGroup() {
        groupAlphas.pop()
      },
    })
    page.run(dev, mupdf.Matrix.identity)
    dev.close()
  } catch {
    // Text extraction still proceeds (the near-background-colour check
    // applies without paint order), but the failure is disclosed: tables
    // and borders on this page may be missing (audit M7).
    return {
      strokes, fills, glyphPaths, glyphs, clipGlyphs, paints,
      warnings: ['Vector extraction failed on this page; tables, borders and shading may be missing.'],
    }
  }
  return { strokes, fills, glyphPaths, glyphs, clipGlyphs, paints, warnings: [] }
}

type ColorSpaceLike = {
  isGray?: () => boolean
  isRGB?: () => boolean
  isCMYK?: () => boolean
  isLab?: () => boolean
  isDeviceN?: () => boolean
  isIndexed?: () => boolean
}

/**
 * Convert a mupdf colour to RGB. Component count alone misreads Lab
 * (3 components, not RGB), Separation/DeviceN tints (1 component, where 1
 * is full ink, not white) and Indexed colours (1 component, a palette
 * index), so the colour space decides when it is known (audit M5).
 */
function toRgb(color: unknown, cs?: unknown): Rgb {
  const arr = Array.isArray(color) ? (color as number[]) : [0, 0, 0]
  const space = (cs ?? null) as ColorSpaceLike | null
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
  try {
    if (space?.isLab?.() && arr.length >= 3) {
      // mupdf reports Lab normalised: L in 0..1, a/b in 0..1 centred on 0.5.
      const L = arr[0] * 100
      const a = arr[1] * 255 - 128
      const b = arr[2] * 255 - 128
      const fy = (L + 16) / 116
      const fx = fy + a / 500
      const fz = fy - b / 200
      const inv = (t: number) => (t > 6 / 29 ? t * t * t : 3 * (6 / 29) ** 2 * (t - 16 / 116))
      // D50 white point, then XYZ -> linear sRGB (approx; shading tint only).
      const X = inv(fx) * 0.9642
      const Y = L > 903.3 * (6 / 29) ** 3 ? fy ** 3 : L / 903.3
      const Z = inv(fz) * 0.8251
      const lin: Rgb = [
        3.2406 * X - 1.5372 * Y - 0.4986 * Z,
        -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
        0.0557 * X - 0.204 * Y + 1.057 * Z,
      ]
      return lin.map((v) => clamp01(v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055)) as Rgb
    }
    if (space?.isDeviceN?.()) {
      // Spot-colour tints: no palette to resolve against, approximate the
      // ink coverage as grey (tint 1 = full ink = dark, not white).
      const ink = clamp01(Math.max(...arr, 0))
      const g = 1 - ink
      return [g, g, g]
    }
    if (space?.isIndexed?.()) return [0.5, 0.5, 0.5]
    if (space?.isGray?.() || arr.length === 1) return [arr[0], arr[0], arr[0]]
    if (space?.isCMYK?.() || arr.length >= 4) {
      const k = arr[3]
      return [(1 - arr[0]) * (1 - k), (1 - arr[1]) * (1 - k), (1 - arr[2]) * (1 - k)]
    }
    if (arr.length === 3) return [arr[0], arr[1], arr[2]]
  } catch {
    // fall through to the component-count reading
  }
  if (arr.length === 1) return [arr[0], arr[0], arr[0]]
  if (arr.length >= 4) {
    const k = arr[3]
    return [(1 - arr[0]) * (1 - k), (1 - arr[1]) * (1 - k), (1 - arr[2]) * (1 - k)]
  }
  if (arr.length === 3) return [arr[0], arr[1], arr[2]]
  return [0, 0, 0]
}

function styleOf(font: Font, size: number, color: Rgb): SpanStyle {
  const rawName = font.getName()
  const name = normalizeFontFamily(rawName)
  return {
    font: name,
    size: Number(size.toFixed(2)),
    color,
    bold: font.isBold() || /bold|heavy|black|semibold|demibold/i.test(rawName),
    italic: font.isItalic() || /italic|oblique/i.test(rawName),
    serif: font.isSerif(),
  }
}

type CharRec = {
  c: string
  x: number
  right: number
  top: number
  bottom: number
  baseline: number
  style: SpanStyle
}

function buildSpans(chars: CharRec[]): { spans: Span[]; text: string } {
  const spans: Span[] = []
  let full = ''
  for (const ch of chars) {
    full += ch.c
    const last = spans[spans.length - 1]
    const same =
      last &&
      last.font === ch.style.font &&
      Math.abs(last.size - ch.style.size) < 0.05 &&
      last.bold === ch.style.bold &&
      last.italic === ch.style.italic &&
      !!last.superScript === !!ch.style.superScript &&
      !!last.subScript === !!ch.style.subScript &&
      !!last.underline === !!ch.style.underline &&
      !!last.strike === !!ch.style.strike &&
      last.link === ch.style.link &&
      Math.abs(last.color[0] - ch.style.color[0]) < 0.01 &&
      Math.abs(last.color[1] - ch.style.color[1]) < 0.01 &&
      Math.abs(last.color[2] - ch.style.color[2]) < 0.01
    if (same) {
      last.text += ch.c
      last.width = ch.right - last.x
    } else {
      spans.push({ ...ch.style, text: ch.c, x: ch.x, width: Math.max(0, ch.right - ch.x) })
    }
  }
  return { spans, text: spans.map((s) => s.text).join('').replace(/\s+/g, ' ').trim() }
}

function lineFromChars(chars: CharRec[]): TextLine | null {
  if (!chars.length) return null
  // Tag raised/lowered small glyphs inside one fragment (exponents,
  // footnote markers, chemical subscripts) against the dominant baseline.
  const sizeCounts0 = new Map<number, number>()
  for (const c of chars) sizeCounts0.set(c.style.size, (sizeCounts0.get(c.style.size) ?? 0) + c.c.length)
  let domSize = 0
  let domCount = -1
  for (const [s, n] of sizeCounts0) if (n > domCount) { domCount = n; domSize = s }
  const domChars = chars.filter((c) => Math.abs(c.style.size - domSize) < 0.05)
  const domBaseline = domChars.length
    ? domChars.map((c) => c.baseline).sort((a, b) => a - b)[Math.floor(domChars.length / 2)]
    : chars[0].baseline
  for (const c of chars) {
    if (!c.c.trim() || c.style.size > domSize * 0.85) continue
    if (c.baseline < domBaseline - domSize * 0.12) c.style = { ...c.style, superScript: true }
    else if (c.baseline > domBaseline + domSize * 0.12) c.style = { ...c.style, subScript: true }
  }
  const { spans, text } = buildSpans(chars)
  if (!text) return null
  const x = Math.min(...chars.map((c) => c.x))
  const right = Math.max(...chars.map((c) => c.right))
  const top = Math.min(...chars.map((c) => c.top))
  const bottom = Math.max(...chars.map((c) => c.bottom))
  // Dominant size = the size carrying the most characters.
  const sizeCounts = new Map<number, number>()
  for (const c of chars) sizeCounts.set(c.style.size, (sizeCounts.get(c.style.size) ?? 0) + c.c.length)
  let size = 10
  let best = -1
  for (const [s, n] of sizeCounts) {
    if (n > best) {
      best = n
      size = s
    }
  }
  return {
    spans,
    x: Number(x.toFixed(2)),
    y: Number(top.toFixed(2)),
    width: Number((right - x).toFixed(2)),
    height: Number((bottom - top).toFixed(2)),
    size,
    baseline: Number(domBaseline.toFixed(2)),
    // Spans keep their surrounding spaces so adjacent fragments merge cleanly.
    text: spans.map((s) => s.text).join('').trim(),
  }
}

type RawChar = {
  c: string
  origin: [number, number]
  quad: number[]
  style: SpanStyle
}

/**
 * Decide whether a structured-text glyph was visible to a reader.
 *
 * Structured text reports every glyph in the content stream, including
 * white-on-white text, invisible (render-mode-3) text, transparent text and
 * text covered by a later opaque box — revealing any of those in the DOCX
 * would undo a visual redaction. The paint-order record from the device
 * pass says how each glyph was painted and what was painted around it.
 * Near-background colours and mostly-transparent glyphs are excluded too:
 * erring towards hiding borderline text is the safe direction here, at the
 * cost of dropping very faint watermarks. Glyphs the device pass could not
 * account for are kept unless they are near-white with no dark paint under
 * them (white-on-black headings survive).
 */
function makeVisibilityFilter(
  glyphs: PaintedGlyph[],
  clipGlyphs: { c: string; x: number; y: number }[],
  paints: PaintRect[],
): (ch: RawChar) => boolean {
  // Spatial hash of painted glyphs by origin, for matching to structured text.
  const cell = 4
  const grid = new Map<string, (PaintedGlyph & { used?: boolean })[]>()
  for (const g of glyphs) {
    const key = `${Math.floor(g.x / cell)},${Math.floor(g.y / cell)}`
    const bucket = grid.get(key)
    if (bucket) bucket.push(g)
    else grid.set(key, [g])
  }
  const matchGlyph = (ch: RawChar): PaintedGlyph | null => {
    const gx = Math.floor(ch.origin[0] / cell)
    const gy = Math.floor(ch.origin[1] / cell)
    let best: (PaintedGlyph & { used?: boolean }) | null = null
    let bestScore = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const g of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (g.used) continue
          const dist = Math.hypot(g.x - ch.origin[0], g.y - ch.origin[1])
          if (dist > 2) continue
          // Prefer the same character; a close origin alone still matches
          // when unicode mapping differs between the two passes.
          const score = dist + (g.c === ch.c ? 0 : 10)
          if (score < bestScore) {
            bestScore = score
            best = g
          }
        }
      }
    }
    if (best && bestScore <= 2 + 10) {
      // A character mismatch is only trusted at a near-identical origin.
      if (best.c !== ch.c && bestScore - 10 > 0.75) return null
      best.used = true
      return best
    }
    return null
  }
  const paintsAt = (x: number, y: number) =>
    paints.filter((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1)

  return (ch: RawChar): boolean => {
    if (!ch.c.trim()) return true // spaces carry no secret and separate words
    const cx = (ch.quad[0] + ch.quad[2] + ch.quad[4] + ch.quad[6]) / 4
    const cy = (ch.quad[1] + ch.quad[3] + ch.quad[5] + ch.quad[7]) / 4
    const here = paintsAt(cx, cy)
    const glyph = matchGlyph(ch)
    if (!glyph) {
      // Painted only into a clip path (render mode 7): invisible.
      const clipOnly = clipGlyphs.some(
        (g) => g.c === ch.c && Math.hypot(g.x - ch.origin[0], g.y - ch.origin[1]) <= 2,
      )
      if (clipOnly) return false
      // Unaccounted glyph: drop near-white text unless dark paint under it
      // (at any point in the stream) could have made it visible.
      const nearWhite = ch.style.color.every((v) => v > 0.95)
      if (nearWhite) {
        const darkUnder = here.some(
          (r) => r.alpha >= 0.95 && (r.color === null || r.color.some((v) => v < 0.9)),
        )
        if (!darkUnder) return false
      }
      return true
    }
    if (glyph.invisible || glyph.alpha <= 0.05) return false
    // Later opaque paint over the glyph centre occludes it.
    if (here.some((r) => r.seq > glyph.seq && r.alpha >= 0.95)) return false
    // Background: topmost opaque paint under the glyph, else the white page.
    let bg: Rgb | null = [1, 1, 1]
    for (const r of here) {
      if (r.seq < glyph.seq && r.alpha >= 0.95) bg = r.color
    }
    if (!bg) return true // over a photo/shading: background unknowable
    const eff = ch.style.color.map((c, i) => glyph.alpha * c + (1 - glyph.alpha) * bg![i])
    const maxDiff = Math.max(...eff.map((c, i) => Math.abs(c - bg![i])))
    return maxDiff > 0.05
  }
}

/** Extract a single page's text lines and images via the structured-text walker. */
export function extractPageModel(page: Page, pageNumber: number, fontStore?: Map<string, EmbeddedFont>): PageModel {
  const bounds = page.getBounds()
  const displayWidth = Number((bounds[2] - bounds[0]).toFixed(2))
  const displayHeight = Number((bounds[3] - bounds[1]).toFixed(2))

  // Paint-order pass first: visibility filtering needs it, and the strokes /
  // fills it collects are in display coordinates like everything else here.
  const { strokes, fills, glyphPaths, glyphs, clipGlyphs, paints, warnings } =
    extractStrokesAndFills(page)
  const isVisible = makeVisibilityFilter(glyphs, clipGlyphs, paints)

  const rawLines: { direction: [number, number]; chars: RawChar[] }[] = []
  const images: ImageBlock[] = []
  let droppedImages = 0
  let current: RawChar[] = []
  let currentDirection: [number, number] = [1, 0]

  const flush = () => {
    if (current.length) rawLines.push({ direction: currentDirection, chars: current })
    current = []
  }

  const st = page.toStructuredText(STEXT_OPTIONS)
  st.walk({
    beginLine(_bbox, _wmode, direction) {
      flush()
      currentDirection = [direction?.[0] ?? 1, direction?.[1] ?? 0]
    },
    onChar(c, origin, font, size, quad, color) {
      const style = styleOf(font, size, toRgb(color))
      current.push({
        // Ligatures expand, soft hyphens/zero-width drop (audit M8), so
        // search and copy work on the converted text.
        c: c.trim() ? normalizeExtractedText(c) || ' ' : ' ',
        origin: [origin[0], origin[1]],
        quad: [...quad],
        style,
      })
    },
    endLine() {
      flush()
    },
    endTextBlock() {
      flush()
    },
    onImageBlock(bbox, _transform, image) {
      const w = bbox[2] - bbox[0]
      const h = bbox[3] - bbox[1]
      const pxW = image.getWidth()
      const pxH = image.getHeight()
      // Small icons/bullets/logos are content: keep anything at least ~1.5pt
      // (a 3x3pt icon used to vanish). Image masks paint in the current
      // colour, which structured text does not report, so a mask cannot be
      // reproduced faithfully; count it for disclosure instead of dropping
      // it silently. The same goes for degenerate/unreadable images.
      if (image.getImageMask() || w < 1.5 || h < 1.5 || pxW < 1 || pxH < 1) {
        droppedImages++
        return
      }
      let png: Uint8Array
      try {
        // Preserve SMask transparency: combine the image with its soft mask
        // so the PNG carries alpha instead of a flattened background.
        const mask = image.getMask?.()
        if (mask && mupdfModule) {
          try {
            const combined = new mupdfModule.Image(image.toPixmap(), mask)
            png = new Uint8Array(combined.toPixmap().asPNG())
          } catch {
            png = new Uint8Array(image.toPixmap().asPNG())
          }
        } else {
          png = new Uint8Array(image.toPixmap().asPNG())
        }
      } catch {
        droppedImages++
        return
      }
      images.push({
        x: Number(bbox[0].toFixed(2)),
        y: Number(bbox[1].toFixed(2)),
        width: Number(w.toFixed(2)),
        height: Number(h.toFixed(2)),
        png,
        pxWidth: pxW,
        pxHeight: pxH,
      })
    },
  })
  flush()

  // Rotated pages (audit C4): structured text arrives in display
  // coordinates, so on a 90/270-degree page the text runs vertically and
  // line geometry built from quad min/max scrambles order and extents.
  // When the dominant text direction is not left-to-right, rotate the whole
  // page model back into reading orientation (lines horizontal, first line
  // first) and swap the page dimensions to match.
  const directionCounts = new Map<string, number>()
  let totalChars = 0
  for (const line of rawLines) {
    const key = `${Math.round(line.direction[0])},${Math.round(line.direction[1])}`
    const n = line.chars.filter((ch) => ch.c.trim()).length
    directionCounts.set(key, (directionCounts.get(key) ?? 0) + n)
    totalChars += n
  }
  let dominant = '1,0'
  let dominantCount = 0
  for (const [key, n] of directionCounts) {
    if (n > dominantCount) {
      dominant = key
      dominantCount = n
    }
  }
  const rotate = dominant !== '1,0' && dominantCount > totalChars / 2 ? dominant : null
  const W = displayWidth
  const H = displayHeight
  const mapPoint = (x: number, y: number): [number, number] => {
    if (rotate === '0,1') return [y, W - x]
    if (rotate === '0,-1') return [H - y, x]
    if (rotate === '-1,0') return [W - x, H - y]
    return [x, y]
  }
  const mapRect = (x: number, y: number, w: number, h: number) => {
    const pts = [mapPoint(x, y), mapPoint(x + w, y), mapPoint(x, y + h), mapPoint(x + w, y + h)]
    const xs = pts.map((pt) => pt[0])
    const ys = pts.map((pt) => pt[1])
    return {
      x: Number(Math.min(...xs).toFixed(2)),
      y: Number(Math.min(...ys).toFixed(2)),
      width: Number((Math.max(...xs) - Math.min(...xs)).toFixed(2)),
      height: Number((Math.max(...ys) - Math.min(...ys)).toFixed(2)),
    }
  }
  const width = rotate === '0,1' || rotate === '0,-1' ? displayHeight : displayWidth
  const height = rotate === '0,1' || rotate === '0,-1' ? displayWidth : displayHeight

  const lines: TextLine[] = []
  for (const raw of rawLines) {
    const chars: CharRec[] = []
    for (const ch of raw.chars) {
      if (!isVisible(ch)) continue
      const corners = [
        mapPoint(ch.quad[0], ch.quad[1]),
        mapPoint(ch.quad[2], ch.quad[3]),
        mapPoint(ch.quad[4], ch.quad[5]),
        mapPoint(ch.quad[6], ch.quad[7]),
      ]
      const xs = corners.map((pt) => pt[0])
      const ys = corners.map((pt) => pt[1])
      const left = Math.min(...xs)
      const right = Math.max(...xs)
      chars.push({
        c: ch.c,
        x: left,
        // Keep the space glyph's extent: it separates adjacent spans.
        right: ch.c.trim() ? right : Math.max(right, left + 0.1),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
        baseline: mapPoint(ch.origin[0], ch.origin[1])[1],
        style: ch.style,
      })
    }
    // In reading orientation a line's glyphs run left to right; structured
    // text already yields them in reading order, but sort defensively for
    // the rotated cases where display order ran along the other axis.
    if (rotate) chars.sort((a, b) => a.x - b.x)
    const line = lineFromChars(chars)
    if (line) lines.push(line)
  }

  // mupdf's walker starts a new line per font change, so a single visual line
  // with mixed styles arrives as several fragments on the same baseline.
  const merged = mergeBaselineFragments(lines)
  merged.sort((a, b) => a.y - b.y || a.x - b.x)
  const charCount = merged.reduce((sum, l) => sum + l.text.length, 0)

  const mappedImages = rotate
    ? images.map((img) => ({ ...img, ...mapRect(img.x, img.y, img.width, img.height) }))
    : images
  const mappedFills = rotate
    ? fills.map((fill) => ({ ...fill, ...mapRect(fill.x, fill.y, fill.width, fill.height) }))
    : fills
  const mappedStrokes = rotate
    ? strokes.map((stroke) => {
        const a =
          stroke.dir === 'h' ? mapPoint(stroke.start, stroke.pos) : mapPoint(stroke.pos, stroke.start)
        const b =
          stroke.dir === 'h' ? mapPoint(stroke.end, stroke.pos) : mapPoint(stroke.pos, stroke.end)
        const horizontal = Math.abs(a[1] - b[1]) <= Math.abs(a[0] - b[0])
        return {
          ...stroke,
          dir: horizontal ? ('h' as const) : ('v' as const),
          pos: Number((horizontal ? a[1] : a[0]).toFixed(2)),
          start: Number((horizontal ? Math.min(a[0], b[0]) : Math.min(a[1], b[1])).toFixed(2)),
          end: Number((horizontal ? Math.max(a[0], b[0]) : Math.max(a[1], b[1])).toFixed(2)),
        }
      })
    : strokes

  // Scanned page with a text layer (audit C3): emitting both the full-page
  // image and the text duplicates the content in the DOCX. When a
  // near-full-page image sits under a substantial text layer spread over
  // the page, keep the editable text and drop the image. A short caption
  // under a scan does not trigger this (the page then routes to OCR/visual
  // by char count), and smaller images are untouched. Trade-off: a
  // full-page background (certificate border, letterhead scan) under real
  // text is dropped along with the scan it resembles.
  const textSpan =
    merged.length > 0
      ? Math.max(...merged.map((l) => l.y + l.height)) - Math.min(...merged.map((l) => l.y))
      : 0
  const substantialTextLayer = charCount >= 40 && (merged.length >= 6 || textSpan >= height * 0.5)
  const keptImages = substantialTextLayer
    ? mappedImages.filter((img) => (img.width * img.height) / Math.max(1, width * height) < 0.85)
    : mappedImages

  // Links, form fields and annotations (audit H6): these used to vanish
  // without a note. External links attach to the spans they cover; form
  // values become plain text lines (never password fields); other visible
  // annotations are counted so the result can disclose the loss.
  const links: NonNullable<PageModel['links']> = []
  let internalLinks = 0
  const formFields: NonNullable<PageModel['formFields']> = []
  let annotationCount = 0
  try {
    for (const link of page.getLinks()) {
      const uri = link.getURI()
      const b = link.getBounds()
      const rect = mapRect(b[0], b[1], b[2] - b[0], b[3] - b[1])
      if (/^(https?:|mailto:)/i.test(uri)) links.push({ ...rect, uri })
      else if (uri) internalLinks++
    }
  } catch {
    warnings.push('Link extraction failed on this page; hyperlinks may be missing.')
  }
  try {
    const pdfPage2 = page as PDFPage
    if (typeof pdfPage2.getWidgets === 'function') {
      for (const widget of pdfPage2.getWidgets()) {
        try {
          if (widget.isPassword?.()) continue // never surface password values
          const value = (widget.getValue() ?? '').trim()
          if (!value || value === 'Off') continue
          const b = widget.getBounds()
          const rect = mapRect(b[0], b[1], b[2] - b[0], b[3] - b[1])
          formFields.push({ name: widget.getName() || widget.getLabel() || 'field', value, ...rect })
        } catch {
          // one bad widget must not lose the page
        }
      }
    }
    if (typeof pdfPage2.getAnnotations === 'function') {
      for (const annot of pdfPage2.getAnnotations()) {
        const type = annot.getType()
        if (type === 'Link' || type === 'Widget' || type === 'Popup') continue
        // Hidden/no-view annotations are not reader-visible content.
        const flags = annot.getFlags()
        if (flags & 2 || flags & 32) continue // IS_HIDDEN | IS_NO_VIEW
        annotationCount++
      }
    }
  } catch {
    warnings.push('Annotation/form-field extraction failed on this page; some values may be missing.')
  }
  if (links.length) {
    for (const line of merged) {
      for (const span of line.spans) {
        const cx = span.x + span.width / 2
        const cy = line.y + line.height / 2
        const hit = links.find((l) => cx >= l.x - 1 && cx <= l.x + l.width + 1 && cy >= l.y - 1 && cy <= l.y + l.height + 1)
        if (hit) span.link = hit.uri
      }
    }
  }
  // Form values whose appearance stream was not already extracted as text
  // become lines at the field position, so filled forms keep their answers.
  for (const field of formFields) {
    const already = merged.some(
      (l) => Math.abs(l.y - field.y) < Math.max(14, field.height) && l.text.includes(field.value),
    )
    if (already) continue
    const size = Math.max(8, Math.min(14, field.height * 0.7 || 11))
    merged.push({
      spans: [{
        font: 'Helvetica', size, color: [0, 0, 0], bold: false, italic: false, serif: false,
        text: field.value, x: field.x, width: Math.max(field.width, field.value.length * size * 0.5),
      }],
      x: field.x,
      y: field.y,
      width: Math.max(field.width, field.value.length * size * 0.5),
      height: Math.max(field.height, size * 1.2),
      size,
      baseline: field.y + size,
      text: field.value,
    })
  }
  merged.sort((a, b) => a.y - b.y || a.x - b.x)

  // Underline / strikethrough: a thin horizontal stroke hugging a span
  // (length close to the span width, so table rules do not qualify).
  for (const line of merged) {
    for (const span of line.spans) {
      if (!span.text.trim() || span.width < 4) continue
      for (const stroke of mappedStrokes) {
        if (stroke.dir !== 'h' || stroke.width > 2.5) continue
        const len = stroke.end - stroke.start
        if (len < span.width * 0.75 || len > span.width * 1.35 + 6) continue
        const overlap = Math.min(stroke.end, span.x + span.width) - Math.max(stroke.start, span.x)
        if (overlap < span.width * 0.75) continue
        if (stroke.pos > line.baseline + span.size * 0.04 && stroke.pos < line.baseline + span.size * 0.3) {
          span.underline = true
        } else if (stroke.pos < line.baseline - span.size * 0.08 && stroke.pos > line.baseline - span.size * 0.42) {
          span.strike = true
        }
      }
    }
  }

  // Extract embedded font programs when a document-level store is supplied.
  const pdfPage = page as PDFPage
  if (fontStore && typeof pdfPage.getObject === 'function') {
    try {
      extractPageFonts(pdfPage, fontStore, warnings)
    } catch {
      warnings.push('Embedded-font extraction failed on this page; Word will substitute fonts.')
    }
  }
  const suspiciousChars = merged.reduce((sum, l) => sum + countSuspiciousChars(l.text), 0)
  return {
    page: pageNumber,
    width,
    height,
    lines: merged,
    images: keptImages,
    strokes: mappedStrokes,
    fills: mappedFills,
    glyphPaths,
    charCount: merged.reduce((sum, l) => sum + l.text.length, 0),
    links: links.length ? links : undefined,
    internalLinks: internalLinks || undefined,
    formFields: formFields.length ? formFields : undefined,
    annotationCount: annotationCount || undefined,
    droppedImages: droppedImages || undefined,
    warnings: warnings.length ? [...new Set(warnings)] : undefined,
    suspiciousChars: suspiciousChars || undefined,
  }
}

/** Merges line fragments that share a baseline and are horizontally adjacent. */
function mergeBaselineFragments(lines: TextLine[]): TextLine[] {
  // First attach raised/lowered small fragments (exponents, footnote
  // markers, chemical subscripts) to the line they belong to. Sorted by
  // baseline alone, a superscript fragment lands *before* its sentence and
  // a subscript at its end, which changes the meaning (E = mc2, H2O).
  const pool = lines.map((l) => ({ ...l, spans: [...l.spans] }))
  const absorbed = new Set<TextLine>()
  for (const frag of pool) {
    if (frag.text.trim().length > 6 || absorbed.has(frag)) continue
    let best: TextLine | null = null
    let bestScore = Infinity
    for (const host of pool) {
      if (host === frag || absorbed.has(host)) continue
      if (frag.size > host.size * 0.85) continue
      const offset = frag.baseline - host.baseline
      // Raised: baseline above the host's; lowered: below it. A caption or
      // the next text line sits a full line pitch away, outside this band.
      const raised = offset < -host.size * 0.12 && offset > -host.size * 0.7
      const lowered = offset > host.size * 0.1 && offset < host.size * 0.5
      if (!raised && !lowered) continue
      // Horizontally inside the host line or immediately after/before it.
      const gapAfter = frag.x - (host.x + host.width)
      const gapBefore = host.x - (frag.x + frag.width)
      if (gapAfter > host.size * 1.2 || gapBefore > host.size * 1.2) continue
      const score = Math.abs(offset) + Math.max(0, gapAfter, gapBefore)
      if (score < bestScore) { bestScore = score; best = host }
    }
    if (!best) continue
    const raised = frag.baseline < best.baseline
    const tagged = frag.spans.map((sp) => ({
      ...sp,
      superScript: raised || undefined,
      subScript: !raised || undefined,
    }))
    // Insert at the fragment's x position, not at the end of the line.
    const idx = best.spans.findIndex((sp) => sp.x > frag.x + 0.5)
    if (idx < 0) best.spans.push(...tagged)
    else best.spans.splice(idx, 0, ...tagged)
    best.text = best.spans.map((sp) => sp.text).join('').replace(/\s+/g, ' ').trim()
    const right = Math.max(best.x + best.width, frag.x + frag.width)
    best.width = Number((right - Math.min(best.x, frag.x)).toFixed(2))
    best.x = Math.min(best.x, frag.x)
    const bottom = Math.max(best.y + best.height, frag.y + frag.height)
    best.y = Math.min(best.y, frag.y)
    best.height = Number((bottom - best.y).toFixed(2))
    absorbed.add(frag)
  }
  const remaining = pool.filter((l) => !absorbed.has(l))

  const sorted = [...remaining].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const out: TextLine[] = []
  for (const line of sorted) {
    const prev = out[out.length - 1]
    const sameBaseline = prev && Math.abs(prev.baseline - line.baseline) <= Math.max(1.5, Math.max(prev.size, line.size) * 0.35)
    const gap = prev ? line.x - (prev.x + prev.width) : Infinity
    if (prev && sameBaseline && gap <= Math.max(prev.size, line.size) * 1.5 && gap >= -Math.max(prev.size, line.size)) {
      const lastSpan = prev.spans[prev.spans.length - 1]
      const firstSpan = line.spans[0]
      const needsSpace =
        lastSpan &&
        firstSpan &&
        !/\s$/.test(lastSpan.text) &&
        !/^\s/.test(firstSpan.text) &&
        !firstSpan.superScript &&
        !firstSpan.subScript &&
        !lastSpan.superScript &&
        !lastSpan.subScript &&
        gap > Math.max(1, lastSpan.size * 0.15)
      if (lastSpan && firstSpan && needsSpace) {
        prev.spans.push({ ...lastSpan, text: ' ', width: gap, footnoteSpans: undefined })
      }
      // Keep spans in x order when fragments interleave (script spans).
      prev.spans.push(...line.spans)
      prev.spans.sort((a, b) => a.x - b.x)
      prev.text = prev.spans.map((s) => s.text).join('').replace(/\s+/g, ' ').trim()
      const right = Math.max(prev.x + prev.width, line.x + line.width)
      const bottom = Math.max(prev.y + prev.height, line.y + line.height)
      prev.width = Number((right - prev.x).toFixed(2))
      prev.height = Number((bottom - prev.y).toFixed(2))
      continue
    }
    out.push({ ...line, spans: [...line.spans] })
  }
  return out
}

export type ExtractedDocument = {
  pages: PageModel[]
  fonts: EmbeddedFont[]
  title?: string
  author?: string
}

/**
 * Extract every page, the embedded fonts and the document metadata in one
 * mupdf pass. The pipeline used to parse the PDF three times (extract,
 * fonts, pdf.js) and never destroy any of the documents (audit M1).
 * Throws on password-protected input.
 */
export async function extractPdfDocument(
  bytes: Uint8Array | ArrayBuffer,
  onProgress?: (message: string) => void,
  signal?: AbortSignal,
): Promise<ExtractedDocument> {
  if (signal?.aborted) throw new Error('Cancelled.')
  // Dynamic import keeps the ~10 MB mupdf chunk out of the initial payload.
  const mupdf = await import('mupdf')
  mupdfModule = mupdf
  const doc = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf')
  try {
    if (doc.needsPassword()) throw new Error('This PDF is password protected. Unlock it first.')
    const fontStore = new Map<string, EmbeddedFont>()
    const pages: PageModel[] = []
    const count = doc.countPages()
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) throw new Error('Cancelled.')
      onProgress?.(`Analysing page ${i + 1} / ${count}`)
      const page = doc.loadPage(i) as PDFPage
      try {
        pages.push(extractPageModel(page, i + 1, fontStore))
      } finally {
        page.destroy?.()
      }
    }
    const meta = (key: string) => {
      try {
        const value = doc.getMetaData(key)?.trim()
        return value || undefined
      } catch {
        return undefined
      }
    }
    return {
      pages,
      fonts: [...fontStore.values()],
      title: meta(mupdf.Document.META_INFO_TITLE),
      author: meta(mupdf.Document.META_INFO_AUTHOR),
    }
  } finally {
    doc.destroy?.()
  }
}

/** Extract every page of a PDF. Throws on password-protected input. */
export async function extractPdf(
  bytes: Uint8Array | ArrayBuffer,
  onProgress?: (message: string) => void,
): Promise<PageModel[]> {
  return (await extractPdfDocument(bytes, onProgress)).pages
}

/** Extract all unique embedded font programs from the PDF. */
export async function extractEmbeddedFonts(bytes: Uint8Array | ArrayBuffer): Promise<EmbeddedFont[]> {
  return (await extractPdfDocument(bytes)).fonts
}
