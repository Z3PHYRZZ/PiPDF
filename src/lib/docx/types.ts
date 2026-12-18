/** Shared model for the PDF-to-DOCX reconstruction pipeline. */

export type Rgb = [number, number, number]

export type SpanStyle = {
  /** Font name as reported by the PDF (e.g. "Times-Bold"). */
  font: string
  /** Font size in PDF points. */
  size: number
  color: Rgb
  bold: boolean
  italic: boolean
  serif: boolean
}

export type Span = SpanStyle & {
  text: string
  /** Left edge in points, top-left origin. */
  x: number
  width: number
}

export type TextLine = {
  spans: Span[]
  x: number
  y: number
  width: number
  height: number
  /** Dominant font size of the line. */
  size: number
  baseline: number
  text: string
}

export type ImageBlock = {
  /** Bounding box in points, top-left origin. */
  x: number
  y: number
  width: number
  height: number
  png: Uint8Array
  pxWidth: number
  pxHeight: number
}

/** A straight stroke segment (horizontal or vertical) in PDF points, top-left origin. */
export type StrokeSegment = {
  /** 'h' = horizontal (y constant), 'v' = vertical (x constant). */
  dir: 'h' | 'v'
  /** Fixed coordinate (y for h, x for v). */
  pos: number
  /** Segment extent along the segment direction. */
  start: number
  end: number
  /** Stroke width in points. */
  width: number
  color: Rgb
}

/** A filled rectangle (potential table cell shading or highlight). */
export type FillRect = {
  x: number
  y: number
  width: number
  height: number
  color: Rgb
}

/** Embedded font program extracted from the PDF (TrueType/CFF), keyed by normalized family name. */
export type EmbeddedFont = {
  /** Normalized family name (e.g. "Times New Roman"). */
  name: string
  /** Font bytes (TTF/OTF). May be a subset. */
  data: Uint8Array
  bold: boolean
  italic: boolean
}

export type PageModel = {
  /** 1-based page number. */
  page: number
  /** Page width/height in points after rotation. */
  width: number
  height: number
  lines: TextLine[]
  images: ImageBlock[]
  /** Straight h/v vector strokes (table borders, underlines, rules). */
  strokes: StrokeSegment[]
  /** Filled rectangles (cell shading, highlights). */
  fills: FillRect[]
  /** Number of small filled paths, a signal for text drawn as vector outlines. */
  glyphPaths?: number
  charCount: number
}

export type TableCellModel = {
  /** Grid row/column of the cell's top-left corner. */
  row: number
  col: number
  /** Span counts (1 = not merged). */
  rowSpan: number
  colSpan: number
  /** Cell content as lines of spans. */
  lines: Span[][]
  /** Background colour when the PDF draws a fill behind the cell. */
  shading?: Rgb
  /** Border widths (pt) and colours for top, right, bottom, left; 0 width = no border. */
  borderWidths?: [number, number, number, number]
  borderColors?: [Rgb, Rgb, Rgb, Rgb]
  /** Row height in points when known (lattice/stream geometry). */
  height?: number
}

export type TableModel = {
  kind: 'table'
  x: number
  y: number
  width: number
  height: number
  cols: number
  rows: number
  /** Column widths in points. */
  columnWidths: number[]
  /** Cell text as spans-per-line, one array per cell (row-major). */
  cells: Span[][][]
  /** Structured cells with merges/borders/shading; preferred over `cells` when present. */
  model?: TableCellModel[]
  /** Row heights in points when derived from geometry. */
  rowHeights?: number[]
  /** Border style source: explicit vector lattice, stream (borderless), or mixed. */
  source?: 'lattice' | 'stream'
  /** Vertical space before the table in points (used when adjacent to a table). */
  spaceBefore?: number
}

export type ParagraphBlock = {
  kind: 'paragraph'
  x: number
  y: number
  width: number
  height: number
  spans: Span[]
  /** Heading level (1-3) when this paragraph is a heading. */
  heading?: 1 | 2 | 3
  align: 'left' | 'center' | 'right' | 'justify'
  spaceBefore: number
  spaceAfter: number
  lineHeight: number
  /** Line spacing multiple relative to the font's single line height. */
  lineSpacing?: number
  firstLineIndent: number
  /** Left/right indents in points relative to the page margin. */
  leftIndent?: number
  rightIndent?: number
}

export type ImageLayoutBlock = {
  kind: 'image'
  x: number
  y: number
  width: number
  height: number
  image: ImageBlock
  /** Vertical space before the image in points. */
  spaceBefore?: number
  /** True when the image overlaps no text and should be anchored at its coordinates. */
  floating: boolean
}

export type Block = ParagraphBlock | ImageLayoutBlock | TableModel

export type PageStrategy = 'object' | 'ocr' | 'visual'

export type PageAnalysis = {
  /** True when the page is suspected to contain text drawn as vector outlines. */
  vectorText?: boolean
  strategy: PageStrategy
  /** True when the page is expected to need human review. */
  review: boolean
  reason: string
  charCount: number
  imageArea: number
  imageCount: number
  columnCount: number
  complexity: number
}

export type PageLayout = {
  /** Embedded font programs used by the text on this page. */
  fonts?: EmbeddedFont[]
  page: PageModel
  analysis: PageAnalysis
  blocks: Block[]
  /** Margins in points derived from the content inliers. */
  margins: { top: number; right: number; bottom: number; left: number }
  columns: number
}

export type DocxPreviewPage = {
  /** Font families embedded in the generated docx for this page. */
  embeddedFonts?: number
  page: number
  width: number
  height: number
  strategy: PageStrategy
  review: boolean
  reason: string
  html: string
  images: number
  tables: number
}
