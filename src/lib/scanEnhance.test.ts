import { describe, expect, it } from 'vitest'
import { downscaleSize, enhancePixels, stretchBounds } from './scanEnhance'
import { clampRenderScale, MAX_CANVAS_PIXELS } from './renderBudget'

function pixels(w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fill(x, y)
      const i = (y * w + x) * 4
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a
    }
  }
  return data
}
const at = (data: Uint8ClampedArray, w: number, x: number, y: number) => data[(y * w + x) * 4]

describe('enhancePixels (M8)', () => {
  it('composites transparent pixels on white, not black', () => {
    const data = pixels(4, 4, () => [0, 0, 0, 0])
    enhancePixels(data, 4, 4, 'gray', true)
    expect(at(data, 4, 0, 0)).toBe(255)
  })

  it('percentile stretch ignores a black border outlier', () => {
    // Paper at 200, ink at 100, one black border row.
    const data = pixels(100, 100, (x, y) =>
      y === 0 ? [0, 0, 0, 255] : x < 50 ? [200, 200, 200, 255] : [100, 100, 100, 255])
    enhancePixels(data, 100, 100, 'gray', true)
    expect(at(data, 100, 10, 50)).toBeGreaterThan(240) // paper -> near white
    expect(at(data, 100, 90, 50)).toBeLessThan(15) // ink -> near black
  })

  it('adaptive B/W keeps text in shadow and in bright areas', () => {
    // Left half bright paper (230) with ink 120; right half shadowed
    // paper (110) with ink 40. A fixed 150 threshold blacks the shadow.
    const data = pixels(200, 60, (x, y) => {
      const ink = y % 20 < 4
      const v = x < 100 ? (ink ? 120 : 230) : ink ? 40 : 110
      return [v, v, v, 255]
    })
    enhancePixels(data, 200, 60, 'bw', true)
    expect(at(data, 200, 50, 10)).toBe(255) // bright paper
    expect(at(data, 200, 50, 1)).toBe(0) // bright ink
    expect(at(data, 200, 150, 10)).toBe(255) // shadow paper, not solid black
    expect(at(data, 200, 150, 1)).toBe(0) // shadow ink
  })

  it('stretchBounds uses percentiles', () => {
    const hist = new Uint32Array(256)
    hist[0] = 10
    hist[100] = 5000
    hist[200] = 5000
    hist[255] = 10
    const { lo, hi } = stretchBounds(hist, 10020)
    expect(lo).toBe(100)
    expect(hi).toBe(200)
  })

  it('downscaleSize caps the long edge', () => {
    expect(downscaleSize(8000, 6000)).toEqual({ width: 3508, height: 2631, scaled: true })
    expect(downscaleSize(1000, 800).scaled).toBe(false)
  })
})

describe('clampRenderScale (M6)', () => {
  it('clamps A3 at 600 DPI to the canvas budget', () => {
    const budget = clampRenderScale(1191, 1684, 600 / 72)
    expect(budget.clamped).toBe(true)
    expect(budget.widthPx * budget.heightPx).toBeLessThanOrEqual(MAX_CANVAS_PIXELS * 1.01)
    expect(budget.effectiveDpi).toBeLessThan(600)
  })

  it('leaves A4 at 300 DPI alone', () => {
    const budget = clampRenderScale(595, 842, 300 / 72)
    expect(budget.clamped).toBe(false)
    expect(budget.effectiveDpi).toBe(300)
  })
})
