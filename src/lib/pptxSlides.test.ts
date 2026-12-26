import { describe, expect, it } from 'vitest'
import { planSplitText, planTextSlide, truncateWithEllipsis } from './pptxSlides'
import type { PageText, TextLine } from './textExtract'

function line(text: string, size: number, y: number): TextLine {
  return { page: 1, text, size, x: 60, y, width: text.length * 5, bold: false }
}

function page(lines: TextLine[]): PageText {
  return { page: 1, width: 595, height: 842, lines }
}

describe('truncateWithEllipsis (audit C7)', () => {
  it('leaves short text untouched', () => {
    expect(truncateWithEllipsis('short', 1600)).toEqual({ text: 'short', truncated: false })
  })

  it('marks truncation with an ellipsis instead of cutting silently', () => {
    const cut = truncateWithEllipsis('word '.repeat(1000), 1600)
    expect(cut.truncated).toBe(true)
    expect(cut.text.endsWith('…')).toBe(true)
    expect(cut.text.length).toBeLessThanOrEqual(1600)
  })
})

describe('planTextSlide (audit C7)', () => {
  it('finds the heading by its own line size, not the first line size', () => {
    // First line is body-sized; the old code tested every paragraph against
    // that size and never found a title.
    const plan = planTextSlide(
      page([
        line('A body-sized opening line that ends with a period.', 11, 760),
        line('Real Heading', 24, 720),
        line('Body text follows the heading here.', 11, 680),
      ]),
      11,
    )
    expect(plan.title).toBe('Real Heading')
    expect(plan.bodyText).toContain('Body text follows')
    expect(plan.bodyText).not.toContain('Real Heading')
  })

  it('removes only the title paragraph instance, not later repeats', () => {
    const plan = planTextSlide(
      page([
        line('Overview', 24, 760),
        line('First section body text goes here.', 11, 720),
        line('Overview', 24, 660),
        line('Second section body text goes here.', 11, 620),
      ]),
      11,
    )
    expect(plan.title).toBe('Overview')
    expect(plan.bodyText).toContain('Overview')
    expect(plan.bodyText).toContain('Second section')
  })

  it('excerpts a dense page with an ellipsis and flags it', () => {
    const lines = [line('Dense Page', 24, 780)]
    for (let i = 0; i < 40; i++) {
      lines.push(line(`Body line ${i} with a fair amount of text to fill the slide up.`, 11, 740 - i * 14))
    }
    const plan = planTextSlide(page(lines), 11)
    expect(plan.truncated).toBe(true)
    expect(plan.bodyText.endsWith('…')).toBe(true)
    expect(plan.bodyText.length).toBeLessThanOrEqual(1600)
  })

  it('falls back to Page N when there is no heading', () => {
    const plan = planTextSlide(page([line('Just body text with a full stop.', 11, 700)]), 11)
    expect(plan.title).toBe('Page 1')
    expect(plan.truncated).toBe(false)
  })
})

describe('planSplitText (audit C7)', () => {
  it('flags truncation when individual pages are cut, even if the join fits', () => {
    // 4 pages/slide, only 2 present, each far over its 450-char slice: the
    // old joined-length check reported nothing.
    const plan = planSplitText(['a'.repeat(2000), 'b'.repeat(2000)], 4)
    expect(plan.truncated).toBe(true)
    expect(plan.text).toContain('…')
  })

  it('does not flag text that fits', () => {
    const plan = planSplitText(['short page text', 'another short page'], 2)
    expect(plan.truncated).toBe(false)
    expect(plan.text).toBe('short page text\n\nanother short page')
  })
})
