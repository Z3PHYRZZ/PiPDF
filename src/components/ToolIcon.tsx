import type { ReactNode } from 'react'

/* Custom icon set for PiPDF tools: 39 distinct 24x24 stroke marks, one per
   tool, each drawn from the tool's actual action. Replaces the single-library
   Lucide look (antislop R-04). stroke=1.6, round caps, currentColor. */
export type ToolIconName = keyof typeof PATHS

const PATHS: Record<string, ReactNode> = {
  // Organize
  merge: (<><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4" /><path d="M3 8h6M3 12h6M3 16h6" /></>),
  split: (<><path d="M6 3h12v18H6z" /><path d="M6 12h12" strokeDasharray="2 2" /></>),
  'remove-pages': (<><path d="M6 3h12v18H6z" /><path d="M9.5 9.5l5 5M14.5 9.5l-5 5" /></>),
  'extract-pages': (<><path d="M6 3h9l3 3v15H6z" /><path d="M15 3v3h3" /><path d="M9 12h7M13 9l3 3-3 3" /></>),
  'reorder-pages': (<><path d="M8 5l4-3 4 3" /><path d="M12 2v9" /><path d="M8 19l4 3 4-3" /><path d="M12 22v-9" /></>),
  rotate: (<><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 3v4h-4" /></>),
  crop: (<><path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M2 6h14a2 2 0 0 1 2 2v14" /></>),
  booklet: (<><path d="M12 5c-2-1.5-5-1.5-8 0v14c3-1.5 6-1.5 8 0c2-1.5 5-1.5 8 0V5c-3-1.5-6-1.5-8 0" /><path d="M12 5v14" /></>),
  poster: (<><path d="M6 3h12v18H6z" /><path d="M6 8h12" /><path d="M9 12h6M9 15h6" opacity="0.5" /></>),
  nup: (<><path d="M3 3h8v8H3z" /><path d="M13 3h8v8h-8z" /><path d="M3 13h8v8H3z" /><path d="M13 13h8v8h-8z" /></>),
  // Optimize
  compress: (<><path d="M4 8V4h4" /><path d="M16 4h4v4" /><path d="M20 16v4h-4" /><path d="M8 20H4v-4" /><path d="M9 9l3 3M15 15l-3-3" /><path d="M15 9l-6 6" /></>),
  'flatten': (<><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 14l9 5 9-5" /><path d="M3 18l9 5 9-5" opacity="0.45" /></>),
  'grayscale': (<><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" /><path d="M8 12h8" /></>),
  // Convert
  'img-to-pdf': (<><path d="M3 5h11v11H3z" /><path d="M3 13l3-3 4 4" /><circle cx="7" cy="8" r="1" /><path d="M17 8h4v13H8v-3" /></>),
  'pdf-to-images': (<><path d="M3 3h11v13H3z" /><path d="M3 12l3-3 5 5" /><circle cx="7" cy="7" r="1" /><path d="M14 8h7v13h-9" /></>),
  'extract-images': (<><path d="M3 3h12v12H3z" /><path d="M3 11l4-4 5 5" /><circle cx="7" cy="7" r="1" /><path d="M15 15l5 5M20 15v5h-5" /></>),
  'pdf-to-docx': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M8.5 11l1.5 5 2-3.5L14 16l1.5-5" /></>),
  'pdf-to-pptx': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M9 15v-4h3a1.5 1.5 0 0 1 0 3H9" /></>),
  'pdf-to-markdown': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M8 16v-4l2 2 2-2v4" /><path d="M15 12v4M15 14l1.5-1.5" /></>),
  'markdown-to-pdf': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M8 12v4l2-2 2 2v-4" /><path d="M15 12l1.5 1.5L15 15" /></>),
  'office-to-pdf': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M8 12h4v4H8z" /><path d="M14 12h3M14 14h3M14 16h3" /></>),
  'pdf-to-text': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M8 11h8M8 14h8M8 17h5" /></>),
  scan: (<><path d="M4 8V5a1 1 0 0 1 1-1h3" /><path d="M16 4h3a1 1 0 0 1 1 1v3" /><path d="M20 16v3a1 1 0 0 1-1 1h-3" /><path d="M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M4 12h16" /></>),
  'ocr': (<><path d="M4 8V5a1 1 0 0 1 1-1h3" /><path d="M16 4h3a1 1 0 0 1 1 1v3" /><path d="M20 16v3a1 1 0 0 1-1 1h-3" /><path d="M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M8 10h8M8 13h6" /></>),
  // Edit
  'fill-form': (<><path d="M4 5h16" /><path d="M4 10h9" /><path d="M4 15h9" /><path d="M13 16l2 2 4-4" /></>),
  'create-form': (<><path d="M4 5h16" /><path d="M4 10h9" /><path d="M4 15h9" /><path d="M16 13v6M13 16h6" /></>),
  annotate: (<><path d="M4 20h16" /><path d="M6 16l9-9 3 3-9 9H6z" /><path d="M13 9l3 3" /></>),
  sign: (<><path d="M3 17c2-6 4-9 5-9s-1 8 1 8 3-6 5-6-1 5 1 5 3-3 6-3" /></>),
  bates: (<><path d="M9 4L7 20" /><path d="M15 4l-2 16" /><path d="M4 9h17" /><path d="M3 15h17" /></>),
  watermark: (<><path d="M5 3h14v18H5z" /><path d="M4 16L16 4M8 20L20 8" strokeDasharray="2 2" /></>),
  'page-numbers': (<><path d="M8 6h12M8 12h12M8 18h12" /><path d="M3 6h1" strokeWidth="2.4" /><path d="M3 12h1" strokeWidth="2.4" /><path d="M3 18h1" strokeWidth="2.4" /></>),
  toc: (<><path d="M4 6h2M9 6h11M4 12h2M9 12h11M4 18h2M9 18h11" /></>),
  compare: (<><path d="M12 3v18" /><path d="M4 7h5M6.5 4.5v5" /><path d="M15 14h5M17.5 16.5v-5" /></>),
  // Security
  redact: (<><path d="M5 3h14v18H5z" /><path d="M8 8h8v3H8z" fill="currentColor" stroke="none" /><path d="M8 15h5" /></>),
  sanitize: (<><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></>),
  'repair': (<><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v4h4" /><path d="M13 10l3 3M10 17l4-4M10 17l-1.5 1.5M17 13l1.5-1.5" /></>),
  metadata: (<><path d="M3 12V5a2 2 0 0 1 2-2h7l9 9-7 7z" /><circle cx="7.5" cy="7.5" r="1.5" /></>),
  protect: (<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /><path d="M12 15v2" /></>),
  unlock: (<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.7-1.5" /><path d="M12 15v2" /></>),
}

/** Every icon name that exists; registry integrity tests assert each tool
 *  id has one, since Home renders ToolIcon by id. */
export const TOOL_ICON_NAMES = Object.keys(PATHS)

export function ToolIcon({ name, className }: { name: string; className?: string }) {
  const node = PATHS[name] ?? PATHS['pdf-to-text']
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {node}
    </svg>
  )
}
