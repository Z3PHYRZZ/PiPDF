import { describe, expect, it } from 'vitest'
import { parseRanges, parseRangesDetailed, parseSplitGroups } from './pdf'

describe('parseRanges bounds', () => {
  it('drops ranges entirely past the last page', () => {
    // "9-12" on 5 pages must not become 5-9 (one-sided clamp bug).
    expect(parseRanges('9-12', 5)).toEqual([])
  })
  it('clamps partially out-of-bounds ranges on both ends', () => {
    expect(parseRanges('4-12', 5)).toEqual([4, 5])
  })
})

describe('split keeps comma ranges as separate parts', () => {
  it('1-2,3-4 parses to two groups via the shipped parser', () => {
    expect(parseSplitGroups('1-2,3-4', 4).groups).toEqual([[1, 2], [3, 4]])
  })
  it('typos and out-of-range tokens are reported, not silently dropped (M16)', () => {
    const { groups, rejected } = parseSplitGroups('1-3, x, 99', 10)
    expect(groups).toEqual([[1, 2, 3]])
    expect(rejected.join(' ')).toMatch(/"x" is not a page/)
    expect(rejected.join(' ')).toMatch(/"99" is outside/)
    expect(parseRangesDetailed('4-12', 5).rejected.join(' ')).toMatch(/clamped to 4-5/)
    expect(parseRangesDetailed('0', 5).rejected).toHaveLength(1)
  })
})
