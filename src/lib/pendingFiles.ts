// Home-dropzone handoff (H5): files dropped on the home page used to be
// thrown away by navigation. They are stashed here, tagged with the tool
// they were routed to, and the destination tool's Dropzone consumes them on
// mount. In-memory only — files never leave the tab.
import { classifyFile, type FileKind } from './validation'
import { getTool } from '../tools/registry'

export type PendingFiles = { toolId: string; files: File[]; at: number }

let pending: PendingFiles | null = null
const MAX_AGE_MS = 2 * 60 * 1000

export function stashPendingFiles(toolId: string, files: File[]): void {
  pending = { toolId, files, at: Date.now() }
}

/** Take (and clear) pending files if they were routed to this tool. */
export function takePendingFiles(toolId: string | undefined): File[] | null {
  if (!pending || !toolId || pending.toolId !== toolId) return null
  if (Date.now() - pending.at > MAX_AGE_MS) {
    pending = null
    return null
  }
  const files = pending.files
  pending = null
  return files.length ? files : null
}

export function clearPendingFiles(): void {
  pending = null
}

export type HomeRoute =
  | { kind: 'tool'; toolId: string; files: File[] }
  | { kind: 'choice'; groups: { kind: FileKind; toolId: string; label: string; files: File[] }[] }
  | { kind: 'unsupported'; files: File[] }

const GROUP_TOOLS: Partial<Record<FileKind, { toolId: string; label: string }>> = {
  pdf: { toolId: 'merge', label: 'PDF tools' },
  office: { toolId: 'office-to-pdf', label: 'Office to PDF' },
  image: { toolId: 'img-to-pdf', label: 'Images to PDF' },
}

/**
 * Decide where home-dropped files go. Homogeneous batches route directly
 * (one PDF → Split, several → Merge); mixed batches return a choice instead
 * of silently guessing Images-to-PDF as before.
 */
export function routeHomeFiles(files: File[]): HomeRoute {
  const byKind = new Map<FileKind, File[]>()
  for (const f of files) {
    const k = classifyFile(f)
    byKind.set(k, [...(byKind.get(k) ?? []), f])
  }
  // A kind is only routable if its target tool actually accepts it in the
  // registry contract (M12) — routing and the manifest cannot drift apart.
  const supported = [...byKind.entries()].filter(([k]) => {
    const target = GROUP_TOOLS[k]
    if (!target) return false
    const tool = getTool(target.toolId)
    return !!tool && tool.accepts.includes(k as 'pdf' | 'image' | 'office')
  })
  if (!supported.length) return { kind: 'unsupported', files }
  if (supported.length === 1 && byKind.size === 1) {
    const [kind, group] = supported[0]
    const toolId = kind === 'pdf' && group.length === 1 ? 'split' : GROUP_TOOLS[kind]!.toolId
    return { kind: 'tool', toolId, files: group }
  }
  return {
    kind: 'choice',
    groups: supported.map(([kind, group]) => ({
      kind,
      toolId: kind === 'pdf' && group.length === 1 ? 'split' : GROUP_TOOLS[kind]!.toolId,
      label: GROUP_TOOLS[kind]!.label,
      files: group,
    })),
  }
}
