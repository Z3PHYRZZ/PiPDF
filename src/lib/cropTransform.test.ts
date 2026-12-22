import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'

// Mirrors the worker transform: viewport fractions -> PDF space.
function toPdfSpace(box: { x: number; y: number; w: number; h: number }, crop: { x: number; y: number; width: number; height: number }) {
  const w = box.w * crop.width
  const h = box.h * crop.height
  const x = crop.x + box.x * crop.width
  const y = crop.y + (crop.height - box.y * crop.height) - h
  return { x, y, w, h }
}

describe('crop preview-to-PDF transform', () => {
  it('top box maps to upper PDF space on an unrotated page', () => {
    const crop = { x: 0, y: 0, width: 400, height: 200 }
    const box = { x: 0.1, y: 0.1, w: 0.8, h: 0.5 }
    const r = toPdfSpace(box, crop)
    expect(r.y).toBeCloseTo(200 - 0.1 * 200 - 100) // 80
    expect(r.x).toBeCloseTo(40)
  })
  it('bottom box maps to lower PDF space', () => {
    const crop = { x: 0, y: 0, width: 400, height: 200 }
    const box = { x: 0.1, y: 0.5, w: 0.8, h: 0.4 }
    const r = toPdfSpace(box, crop)
    expect(r.y).toBeCloseTo(200 - 0.5 * 200 - 80) // 20
  })
  it('respects a nonzero crop origin', () => {
    const crop = { x: 50, y: 30, width: 400, height: 200 }
    const box = { x: 0, y: 0, w: 1, h: 1 }
    const r = toPdfSpace(box, crop)
    expect(r.x).toBe(50)
    expect(r.y).toBe(30)
  })
})
