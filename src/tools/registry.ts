import type { ComponentType } from 'react'

export type ToolCategory = 'Organize' | 'Optimize' | 'Convert' | 'Edit' | 'Security'

export type ToolMeta = {
  id: string
  name: string
  description: string
  category: ToolCategory
  icon: string
  component: () => Promise<{ default: ComponentType }>
  disabled?: string
}

export const tools: ToolMeta[] = [
  {
    id: 'merge',
    name: 'Merge PDF',
    description: 'Combine multiple PDFs into one, in your order.',
    category: 'Organize',
    icon: 'git-merge',
    component: () => import('./MergeTool'),
  },
  {
    id: 'split',
    name: 'Split PDF',
    description: 'Split one PDF into ranges, every N pages, or single pages.',
    category: 'Organize',
    icon: 'scissors',
    component: () => import('./SplitTool'),
  },
  {
    id: 'remove-pages',
    name: 'Remove Pages',
    description: 'Delete pages you pick from a PDF.',
    category: 'Organize',
    icon: 'file-minus',
    component: () => import('./RemovePagesTool'),
  },
  {
    id: 'extract-pages',
    name: 'Extract Pages',
    description: 'Keep only the pages you select.',
    category: 'Organize',
    icon: 'file-output',
    component: () => import('./ExtractPagesTool'),
  },
  {
    id: 'reorder-pages',
    name: 'Reorder Pages',
    description: 'Drag thumbnails into a new page order.',
    category: 'Organize',
    icon: 'arrow-down-up',
    component: () => import('./ReorderPagesTool'),
  },
  {
    id: 'rotate',
    name: 'Rotate PDF',
    description: 'Turn pages 90, 180 or 270 degrees.',
    category: 'Organize',
    icon: 'rotate-cw',
    component: () => import('./RotateTool'),
  },
  {
    id: 'crop',
    name: 'Crop PDF',
    description: 'Crop margins by drawing a box on the first page.',
    category: 'Organize',
    icon: 'crop',
    component: () => import('./CropTool'),
  },
  {
    id: 'nup',
    name: 'N-Up Pages',
    description: 'Put 2, 4, 6 or 9 pages on one sheet.',
    category: 'Organize',
    icon: 'grid-2x2',
    component: () => import('./NUpTool'),
  },
  {
    id: 'compress',
    name: 'Compress PDF',
    description: 'Shrink file size by re-encoding pages as images.',
    category: 'Optimize',
    icon: 'minimize-2',
    component: () => import('./CompressTool'),
  },
  {
    id: 'flatten',
    name: 'Flatten PDF',
    description: 'Bake form fields and make them permanent.',
    category: 'Optimize',
    icon: 'layers',
    component: () => import('./FlattenTool'),
  },
  {
    id: 'grayscale',
    name: 'PDF to Grayscale',
    description: 'Convert every page to black and white.',
    category: 'Optimize',
    icon: 'contrast',
    component: () => import('./GrayscaleTool'),
  },
  {
    id: 'img-to-pdf',
    name: 'Images to PDF',
    description: 'Turn JPG, PNG or WebP images into a PDF.',
    category: 'Convert',
    icon: 'images',
    component: () => import('./ImagesToPdfTool'),
  },
  {
    id: 'pdf-to-images',
    name: 'PDF to Images',
    description: 'Render each page as JPG, PNG or WebP.',
    category: 'Convert',
    icon: 'image',
    component: () => import('./PdfToImagesTool'),
  },
  {
    id: 'extract-images',
    name: 'Extract Images',
    description: 'Pull embedded images out of a PDF at native size.',
    category: 'Convert',
    icon: 'image-down',
    component: () => import('./ExtractImagesTool'),
  },
  {
    id: 'pdf-to-text',
    name: 'PDF to Text',
    description: 'Extract all text from a PDF to a .txt file.',
    category: 'Convert',
    icon: 'file-text',
    component: () => import('./PdfToTextTool'),
  },
  {
    id: 'watermark',
    name: 'Add Watermark',
    description: 'Stamp text or an image across pages.',
    category: 'Edit',
    icon: 'stamp',
    component: () => import('./WatermarkTool'),
  },
  {
    id: 'page-numbers',
    name: 'Page Numbers',
    description: 'Add page numbers in any position and format.',
    category: 'Edit',
    icon: 'list-ordered',
    component: () => import('./PageNumbersTool'),
  },
  {
    id: 'toc',
    name: 'Add Table of Contents',
    description: 'Insert a contents page listing chapters.',
    category: 'Edit',
    icon: 'list-tree',
    component: () => import('./TocTool'),
  },
  {
    id: 'metadata',
    name: 'Edit Metadata',
    description: 'Change title, author, subject and keywords.',
    category: 'Edit',
    icon: 'info',
    component: () => import('./MetadataTool'),
  },
  {
    id: 'protect',
    name: 'Protect PDF',
    description: 'Add a password (AES-256 via qpdf WASM).',
    category: 'Security',
    icon: 'lock',
    component: () => import('./ProtectTool'),
  },
  {
    id: 'unlock',
    name: 'Unlock PDF',
    description: 'Remove a known password from a PDF.',
    category: 'Security',
    icon: 'unlock',
    component: () => import('./UnlockTool'),
  },
]

export const categories: ToolCategory[] = ['Organize', 'Optimize', 'Convert', 'Edit', 'Security']

export function getTool(id: string) {
  return tools.find((t) => t.id === id)
}
