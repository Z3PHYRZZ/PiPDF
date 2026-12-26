import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFName, PDFArray } from 'pdf-lib'
import {
  layoutInline,
  markdownToPdf,
  parseInline,
  parseMarkdown,
  type Block,
} from './markdownToPdf'

const opts = { pageSize: 'a4' as const, margin: 56, fontSize: 11 }
const listOf = (md: string) =>
  parseMarkdown(md).find((b): b is Extract<Block, { kind: 'list' }> => b.kind === 'list')!

describe('parseInline (M1)', () => {
  it('parses bold, italic, code, strike, links and images', () => {
    const runs = parseInline('**bold** _it_ `code` ~~gone~~ [site](https://example.com) ![alt](i.png)')
    expect(runs.find((r) => r.text === 'bold')?.bold).toBe(true)
    expect(runs.find((r) => r.text === 'it')?.italic).toBe(true)
    expect(runs.find((r) => r.text === 'code')?.code).toBe(true)
    expect(runs.find((r) => r.text === 'gone')?.strike).toBe(true)
    expect(runs.find((r) => r.text === 'site')?.link).toBe('https://example.com')
    const image = runs.find((r) => r.image)
    expect(image?.text).toBe('[Image: alt]')
  })

  it('keeps snake_case and unmatched markers literal', () => {
    const runs = parseInline('call foo_bar_baz and **unclosed')
    expect(runs.map((r) => r.text).join('')).toContain('foo_bar_baz')
    expect(runs.map((r) => r.text).join('')).toContain('**unclosed')
  })

  it('strips inline HTML tags but keeps text', () => {
    expect(parseInline('a <b>bold</b> c').map((r) => r.text).join('')).toBe('a bold c')
  })
})

describe('parseMarkdown edges (M2)', () => {
  it('list continuation does not swallow a following heading', () => {
    const blocks = parseMarkdown('- one\n- two\n# Heading')
    expect(blocks.map((b) => b.kind)).toEqual(['list', 'heading'])
    expect(listOf('- one\n- two\n# Heading').items.map((i) => i.text)).toEqual(['one', 'two'])
  })

  it('skips YAML front matter', () => {
    const blocks = parseMarkdown('---\ntitle: Hi\nauthor: Me\n---\n\nBody')
    expect(blocks).toEqual([{ kind: 'paragraph', text: 'Body' }])
  })

  it('supports setext headings and tilde fences', () => {
    expect(parseMarkdown('My Title\n===')[0]).toEqual({ kind: 'heading', level: 1, text: 'My Title' })
    expect(parseMarkdown('Sub\n---')[0]).toEqual({ kind: 'heading', level: 2, text: 'Sub' })
    expect(parseMarkdown('~~~\ncode\n~~~')[0]).toEqual({ kind: 'code', lines: ['code'] })
  })

  it('keeps nesting, ordered start and task state', () => {
    const nested = listOf('- a\n  - b\n    - c')
    expect(nested.items.map((i) => i.level)).toEqual([0, 1, 2])
    const ordered = listOf('5. five\n6. six')
    expect(ordered.start).toBe(5)
    expect(ordered.items.map((i) => i.number)).toEqual([5, 6])
    const tasks = listOf('- [ ] todo\n- [x] done')
    expect(tasks.items.map((i) => i.checked)).toEqual([false, true])
    expect(tasks.items[0].text).toBe('todo')
  })

  it('a year line does not break a paragraph into a list', () => {
    const blocks = parseMarkdown('It happened.\n2024. It was a year.\nMore text.')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('paragraph')
  })

  it('strips closing hashes and parses GFM tables', () => {
    expect(parseMarkdown('## Head ##')[0]).toEqual({ kind: 'heading', level: 2, text: 'Head' })
    const table = parseMarkdown('| Name | Age |\n|:-----|----:|\n| Ana | 3 |')[0]
    expect(table).toEqual({
      kind: 'table',
      headers: ['Name', 'Age'],
      aligns: ['left', 'right'],
      rows: [['Ana', '3']],
    })
  })
})

describe('layoutInline (M3)', () => {
  it('hard-splits a word wider than the column', () => {
    const url = 'https://example.com/' + 'a'.repeat(200)
    const lines = layoutInline([{ text: url }], 100, (t) => t.length * 6)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) {
      expect(line.reduce((s, seg) => s + seg.width, 0)).toBeLessThanOrEqual(100)
    }
    expect(lines.flat().map((s) => s.text).join('')).toBe(url)
  })
})

describe('markdownToPdf rendering (M1/M3/L7)', () => {
  it('renders inline formatting, table and clickable link', async () => {
    const md = [
      '# Title',
      '',
      'Some **bold** and _italic_ and [a link](https://example.com/page).',
      '',
      '| Name | Age |',
      '| ---- | ---: |',
      '| Ana | 3 |',
      '',
      '![diagram](x.png)',
    ].join('\n')
    const out = await markdownToPdf(md, opts)
    expect(out.linkCount).toBe(1)
    expect(out.tableCount).toBe(1)
    expect(out.imagesOmitted).toBe(1)
    const back = await PDFDocument.load(out.bytes)
    const annots = back.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray)
    expect(annots?.size()).toBe(1)
  })

  it('long URL does not overflow or crash', async () => {
    const out = await markdownToPdf('See https://example.com/' + 'a'.repeat(220), opts)
    expect(out.bytes.length).toBeGreaterThan(500)
    expect(out.pageCount).toBe(1)
  })

  it('validates margin and font size instead of spinning', async () => {
    const out = await markdownToPdf('```\n' + 'x'.repeat(500) + '\n```', {
      pageSize: 'a4',
      margin: 400,
      fontSize: Number.NaN,
    })
    expect(out.bytes.length).toBeGreaterThan(500)
  })
})
