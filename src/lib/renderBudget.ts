/**
 * Canvas-size guardrail for page rendering (OCR; PDF-to-Images should
 * adopt the same check). Browsers cap canvas area/side (Safari ~16.7M px,
 * Chrome 16384px per side); past that, renders come back blank/black or
 * the tab dies. Estimate from the viewport before rendering and clamp
 * the scale, disclosing the effective DPI instead of failing silently.
 */

export const MAX_CANVAS_PIXELS = 16_700_000
export const MAX_CANVAS_SIDE = 16384

export type RenderBudget = {
  /** Scale to actually render at (<= requested). */
  scale: number
  widthPx: number
  heightPx: number
  clamped: boolean
  effectiveDpi: number
}

export function clampRenderScale(
  pageWidthPt: number,
  pageHeightPt: number,
  requestedScale: number,
): RenderBudget {
  let scale = requestedScale
  const sideScale = Math.min(
    MAX_CANVAS_SIDE / Math.max(1, pageWidthPt),
    MAX_CANVAS_SIDE / Math.max(1, pageHeightPt),
  )
  scale = Math.min(scale, sideScale)
  const areaScale = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, pageWidthPt * pageHeightPt))
  scale = Math.min(scale, areaScale)
  return {
    scale,
    widthPx: Math.ceil(pageWidthPt * scale),
    heightPx: Math.ceil(pageHeightPt * scale),
    clamped: scale < requestedScale - 1e-9,
    effectiveDpi: Math.round(scale * 72),
  }
}
