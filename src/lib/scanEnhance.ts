/**
 * Scan enhancement on raw RGBA pixels (pure, unit-testable).
 *
 * The old implementation stretched contrast from the global min/max
 * luminance, so one black border or glare pixel defeated it, and B/W used
 * a fixed threshold of 150, so shadows became solid black. Here:
 *  - transparent pixels composite onto white (they used to turn black in
 *    the JPEG, since alpha was ignored in the luminance);
 *  - contrast stretch uses luminance percentiles (2% / 98%), so
 *    outliers do not set the range;
 *  - B/W uses a local adaptive threshold (integral image), so text in a
 *    shadowed half of the page survives.
 */

export type EnhanceMode = 'color' | 'gray' | 'bw'

/** Long-edge cap for stored scans: A4 at ~300 DPI. */
export const MAX_SCAN_EDGE = 3508

export function downscaleSize(
  width: number,
  height: number,
  maxEdge = MAX_SCAN_EDGE,
): { width: number; height: number; scaled: boolean } {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height, scaled: false }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scaled: true,
  }
}

function luminance(data: Uint8ClampedArray, i: number): number {
  return data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114
}

/** Percentile stretch bounds from a luminance histogram. */
export function stretchBounds(
  histogram: Uint32Array,
  total: number,
): { lo: number; hi: number } {
  const lowTarget = total * 0.02
  const highTarget = total * 0.98
  let seen = 0
  let lo = 0
  let hi = 255
  for (let v = 0; v < 256; v++) {
    seen += histogram[v]
    if (seen >= lowTarget) { lo = v; break }
  }
  seen = 0
  for (let v = 255; v >= 0; v--) {
    seen += histogram[v]
    if (seen >= total - highTarget) { hi = v; break }
  }
  if (hi <= lo) return { lo: 0, hi: 255 }
  return { lo, hi }
}

/**
 * Enhance RGBA pixels in place. `autoEnhance=false` returns the pixels
 * with only alpha composited on white (so JPEG encoding is predictable).
 */
export function enhancePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mode: EnhanceMode,
  autoEnhance: boolean,
): void {
  const pixels = width * height
  // Composite alpha on white first, whatever the mode.
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255
    if (a < 1) {
      data[i] = data[i] * a + 255 * (1 - a)
      data[i + 1] = data[i + 1] * a + 255 * (1 - a)
      data[i + 2] = data[i + 2] * a + 255 * (1 - a)
      data[i + 3] = 255
    }
  }
  if (!autoEnhance) return

  const lum = new Float32Array(pixels)
  const histogram = new Uint32Array(256)
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    const l = luminance(data, i)
    lum[p] = l
    histogram[Math.max(0, Math.min(255, Math.round(l)))]++
  }
  const { lo, hi } = stretchBounds(histogram, pixels)
  const span = Math.max(1, hi - lo)
  const stretched = (l: number) => Math.max(0, Math.min(255, ((l - lo) / span) * 255))

  if (mode === 'color') {
    // Apply the luminance stretch as a per-pixel gain so hues survive.
    for (let p = 0, i = 0; p < pixels; p++, i += 4) {
      const l = lum[p]
      if (l < 1) continue
      const gain = Math.min(2.5, stretched(l) / l)
      data[i] = Math.min(255, data[i] * gain)
      data[i + 1] = Math.min(255, data[i + 1] * gain)
      data[i + 2] = Math.min(255, data[i + 2] * gain)
    }
    return
  }

  if (mode === 'gray') {
    for (let p = 0, i = 0; p < pixels; p++, i += 4) {
      const v = stretched(lum[p])
      data[i] = data[i + 1] = data[i + 2] = v
    }
    return
  }

  // B/W: adaptive threshold against the local mean (integral image),
  // computed on stretched luminance. Window ~1/16 of the width.
  const gray = new Float32Array(pixels)
  for (let p = 0; p < pixels; p++) gray[p] = stretched(lum[p])
  const integral = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    let rowSum = 0
    for (let x = 0; x < width; x++) {
      rowSum += gray[y * width + x]
      integral[(y + 1) * (width + 1) + x + 1] =
        integral[y * (width + 1) + x + 1] + rowSum
    }
  }
  const radius = Math.max(8, Math.round(width / 32))
  const offset = 12
  const windowSum = (x0: number, y0: number, x1: number, y1: number) =>
    integral[y1 * (width + 1) + x1] - integral[y0 * (width + 1) + x1] -
    integral[y1 * (width + 1) + x0] + integral[y0 * (width + 1) + x0]
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(height, y + radius + 1)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius)
      const x1 = Math.min(width, x + radius + 1)
      const mean = windowSum(x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0))
      const p = y * width + x
      const v = gray[p] < mean - offset ? 0 : 255
      const i = p * 4
      data[i] = data[i + 1] = data[i + 2] = v
    }
  }
}
