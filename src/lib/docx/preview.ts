/**
 * HTML preview of the reconstructed page.
 *
 * Renders the same Block model that feeds the DOCX builder. Blocks sit at
 * their page positions but with Word-like constraints applied (content
 * width from the section margins, inline images aligned as the builder
 * aligns them, table widths clamped), so overflow the DOCX would have is
 * not hidden by the preview. It is still an approximation, not a paginated
 * Word renderer: exact pagination depends on Word's font metrics.
 */
import type { ImageBlock, PageLayout, Span } from './types'

export type PreviewOptions = {
  /** Resolve an embedded image to a data URL for the preview. */
  imageSrc?: (image: ImageBlock) => string
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function rgb(color: [number, number, number]): string {
  return `rgb(${Math.round(color[0] * 255)},${Math.round(color[1] * 255)},${Math.round(color[2] * 255)})`
}

function spanHtml(span: Span): string {
  // The font name is PDF-supplied: strip anything that could break out of
  // the style attribute or inject CSS rules (`;`, `}`, quotes, parens).
  const family = span.font.replace(/[^a-zA-Z0-9 ,\-]/g, '').trim() || 'serif'
  const style = [
    `font-family:'${family}', serif`,
    `font-size:${span.size}pt`,
    `color:${rgb(span.color)}`,
    span.bold ? 'font-weight:700' : '',
    span.italic ? 'font-style:italic' : '',
    span.underline || span.link ? 'text-decoration:underline' : '',
    span.strike ? 'text-decoration:line-through' : '',
  ]
    .filter(Boolean)
    .join(';')
  let inner = esc(span.text)
  if (span.footnoteSpans?.length) {
    // Reconstructed footnote: marker in place, body as a tooltip (the DOCX
    // carries it as a real footnote at the page foot).
    const body = span.footnoteSpans.map((sp) => sp.text).join('')
    inner = `<sup title="${esc(body)}">${inner}</sup>`
  } else if (span.superScript) inner = `<sup>${inner}</sup>`
  if (span.subScript) inner = `<sub>${inner}</sub>`
  const html = `<span style="${style}">${inner}</span>`
  return span.link && /^(https?:|mailto:)/i.test(span.link)
    ? `<a href="${esc(span.link)}" target="_blank" rel="noopener noreferrer">${html}</a>`
    : html
}

export function layoutToPreviewHtml(layout: PageLayout, options: PreviewOptions = {}): string {
  const { width, height } = layout.page
  const contentWidth = Math.max(72, width - layout.margins.left - layout.margins.right)
  const parts: string[] = []
  parts.push(
    `<div class="pipdf-preview-page" style="position:relative;width:${width}pt;height:${height}pt;background:#fff;overflow:hidden;">`,
  )
  for (const block of layout.blocks) {
    if (block.kind === 'paragraph') {
      const heading = block.heading ? `font-weight:700;` : ''
      const align = block.align === 'center' ? 'center' : block.align === 'right' ? 'right' : block.align === 'justify' ? 'justify' : 'left'
      const baseSize = block.spans[0]?.size ?? 10
      const lineHeight = Math.max(1, block.lineHeight / Math.max(1, baseSize)).toFixed(2)
      const listMarker = block.list === 'bullet' ? '\u2022 ' : block.list === 'number' ? '' : ''
      parts.push(
        `<div style="position:absolute;left:${Math.max(layout.margins.left, Math.min(block.x, width - layout.margins.right - 40))}pt;top:${block.y}pt;width:${Math.min(Math.max(block.width + 20, 40), contentWidth)}pt;max-width:${contentWidth}pt;text-align:${align};line-height:${lineHeight};${heading}">` +
          esc(listMarker) +
          block.spans.map(spanHtml).join('') +
          `</div>`,
      )
    } else if (block.kind === 'image') {
      const src = options.imageSrc?.(block.image)
      if (src) {
        parts.push(
          `<img src="${src}" alt="" style="position:absolute;left:${block.x}pt;top:${block.y}pt;width:${block.width}pt;height:${block.height}pt;object-fit:fill;" />`,
        )
      } else {
        parts.push(
          `<div style="position:absolute;left:${block.x}pt;top:${block.y}pt;width:${block.width}pt;height:${block.height}pt;border:1px dashed #4f8cff;display:flex;align-items:center;justify-content:center;color:#4f8cff;font:10px sans-serif;">image ${block.width.toFixed(0)}×${block.height.toFixed(0)}${block.floating ? ' (anchored)' : ''}</div>`,
        )
      }
    } else if (block.kind === 'table') {
      let rows: string
      if (block.model) {
        rows = Array.from({ length: block.rows }, (_, r) =>
          `<tr>${block.model!
            .filter((c) => c.row === r)
            .map((c) => {
              const content = c.lines.map((line) => line.map(spanHtml).join('')).join('<br>')
              const bg = c.shading ? `background:${rgb(c.shading)};` : ''
              const w = c.borderWidths ?? [0, 0, 0, 0]
              const border = w.some((v) => v > 0)
                ? `border-top:${w[0]}pt solid ${rgb(c.borderColors?.[0] ?? [0.2,0.2,0.2])};border-right:${w[1]}pt solid ${rgb(c.borderColors?.[1] ?? [0.2,0.2,0.2])};border-bottom:${w[2]}pt solid ${rgb(c.borderColors?.[2] ?? [0.2,0.2,0.2])};border-left:${w[3]}pt solid ${rgb(c.borderColors?.[3] ?? [0.2,0.2,0.2])};`
                : 'border:none;'
              const span = `${c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : ''}${c.colSpan > 1 ? ` colspan="${c.colSpan}"` : ''}`
              const align = c.align ? `text-align:${c.align};` : ''
              return `<td${span} style="${border}${bg}${align}padding:1pt 3pt;vertical-align:top;font-size:${c.lines[0]?.[0]?.size ?? 10}pt;">${content}</td>`
            })
            .join('')}</tr>`,
        ).join('')
      } else {
        rows = block.cells
          .map(
            (row) =>
              `<tr>${row
                .map(
                  (cell) =>
                    `<td style="border:none;padding:1pt 3pt;vertical-align:top;font-size:${cell[0]?.size ?? 10}pt;">${cell.map(spanHtml).join('')}</td>`,
                )
                .join('')}</tr>`,
          )
          .join('')
      }
      parts.push(
        `<table style="position:absolute;left:${block.x}pt;top:${block.y}pt;width:${Math.min(block.width, contentWidth)}pt;border-collapse:collapse;table-layout:fixed;">${rows}</table>`,
      )
    }
  }
  parts.push('</div>')
  return parts.join('')
}
