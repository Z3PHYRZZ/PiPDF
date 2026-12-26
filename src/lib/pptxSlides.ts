/**
 * Pure slide-planning logic for PDF-to-PowerPoint text modes (audit C7).
 *
 * Kept out of the tool component so truncation and title detection are
 * testable: text is never cut silently (ellipsis + a flag the caller turns
 * into a result note), the title is chosen by the candidate paragraph's own
 * line size, and only the title paragraph instance is removed from the body
 * (a later paragraph with the same text survives).
 */
import { isHeading, toParagraphLines, type PageText } from './textExtract'

export const PPTX_BODY_LIMIT = 1600
export const PPTX_SPLIT_LIMIT = 1800
export const PPTX_TITLE_LIMIT = 90

/** Cut text to `limit` chars, marking the cut with an ellipsis. */
export function truncateWithEllipsis(
  text: string,
  limit: number,
): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false }
  let cut = text.slice(0, Math.max(0, limit - 1))
  // Prefer a word boundary when one is nearby, so the excerpt does not end
  // mid-word.
  const lastSpace = cut.lastIndexOf(' ')
  if (lastSpace > cut.length - 40 && lastSpace > 0) cut = cut.slice(0, lastSpace)
  return { text: `${cut.trimEnd()}…`, truncated: true }
}

export type TextSlidePlan = {
  title: string
  bodyText: string
  /** Full page text + link URLs for speaker notes (nothing excerpted away). */
  notes: string
  /** True when title or body text was excerpted to fit the slide. */
  truncated: boolean
  hasText: boolean
}

/**
 * Plan one "Editable text" slide from a PDF page: the first heading-sized
 * paragraph near the top becomes the title, everything else is body.
 */
export function planTextSlide(page: PageText, bodySize: number): TextSlidePlan {
  const paragraphs = toParagraphLines(page.lines, bodySize)
  // Only a heading near the top can be the slide title; a heading-sized
  // paragraph deep in the page is a section heading and stays in the body.
  // The candidate is judged by its own first line's size.
  const titleIndex = paragraphs.findIndex(
    (group, i) => i < 3 && group[0] !== undefined && isHeading(group[0], bodySize),
  )
  const rawTitle = titleIndex >= 0 ? paragraphs[titleIndex].map((l) => l.text).join(' ') : ''
  const title = truncateWithEllipsis(rawTitle || `Page ${page.page}`, PPTX_TITLE_LIMIT)
  const body = paragraphs
    .filter((_, i) => i !== titleIndex)
    .map((group) => group.map((l) => l.text).join(' '))
    .filter(Boolean)
    .join('\n\n')
  const bodyCut = truncateWithEllipsis(body, PPTX_BODY_LIMIT)
  const links = [...new Set(page.lines.map((l) => l.link).filter(Boolean))]
  return {
    title: title.text,
    bodyText: bodyCut.text,
    notes: [rawTitle, body, links.length ? `Links: ${links.join(' ')}` : '']
      .filter(Boolean)
      .join('\n\n'),
    truncated: title.truncated || bodyCut.truncated,
    hasText: page.lines.length > 0,
  }
}

/**
 * Plan the text column for one "Image + text" slide. Each page gets an
 * equal slice of the column; `truncated` is set when any page's text was
 * cut, not only when the joined text overflows.
 */
export function planSplitText(
  pageTexts: string[],
  perSlide: number,
): { text: string; truncated: boolean } {
  const perPage = Math.floor(PPTX_SPLIT_LIMIT / Math.max(1, perSlide))
  let truncated = false
  const texts: string[] = []
  for (const pageText of pageTexts) {
    if (!pageText) continue
    const cut = truncateWithEllipsis(pageText, perPage)
    if (cut.truncated) truncated = true
    texts.push(cut.text)
  }
  const joined = truncateWithEllipsis(texts.join('\n\n'), PPTX_SPLIT_LIMIT)
  return { text: joined.text, truncated: truncated || joined.truncated }
}

export type SlideLayoutChoice = {
  width: number
  height: number
  /** True when pages disagree on orientation/aspect (one deck = one size). */
  mixed: boolean
}

/**
 * Pick the deck's slide size from the majority of pages, not page 1 alone
 * (audit M6): a landscape cover followed by portrait pages used to force
 * the whole deck sideways, and square pages letterboxed into 16:9.
 * pptxgenjs allows one layout per deck, so mixed-orientation input is
 * flagged for the result note instead of silently forced.
 */
export function chooseSlideLayout(pages: { width: number; height: number }[]): SlideLayoutChoice {
  if (!pages.length) return { width: 13.333, height: 7.5, mixed: false }
  const aspects = pages.map((p) => p.width / Math.max(1, p.height)).sort((a, b) => a - b)
  const median = aspects[Math.floor(aspects.length / 2)]
  const orientations = new Set(pages.map((p) => (p.width > p.height * 1.05 ? 'l' : p.height > p.width * 1.05 ? 'p' : 's')))
  const mixed = orientations.size > 1
  if (median >= 1.55) return { width: 13.333, height: 7.5, mixed }
  if (median >= 1.15) return { width: 10, height: 7.5, mixed }
  if (median > 0.87) return { width: 10, height: 10, mixed }
  if (median > 0.64) return { width: 7.5, height: 10, mixed }
  return { width: 7.5, height: 13.333, mixed }
}
