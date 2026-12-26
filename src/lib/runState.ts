// Shared run/input state for the one mounted tool. useToolRun publishes
// here; Dropzone, FileChips and ToolLayout subscribe, so every tool gets
// mid-run input disabling and a working Cancel button without per-tool
// wiring (H8 + deferred cancel/option-controls). One tool is mounted at a
// time, so a module-level store is enough and avoids a provider every tool
// would have to remember. Dependency-free (home page bundle).

export type RunState = {
  active: boolean
  progress: string
  /** Disclosure notes collected during the run (e.g. replaced characters). */
  notes: string[]
}

let state: RunState = { active: false, progress: '', notes: [] }
let cancelFn: (() => void) | null = null
let clearErrorFn: (() => void) | null = null
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

export function subscribeRunState(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Back-compat name used by ui.tsx. */
export const subscribeRunActive = subscribeRunState

export function getRunState(): RunState {
  return state
}

export function isRunActive(): boolean {
  return state.active
}

export function setRunActive(active: boolean, cancel?: () => void): void {
  if (active) {
    state = { active: true, progress: state.progress, notes: [] }
    if (cancel) cancelFn = cancel
  } else {
    state = { active: false, progress: '', notes: state.notes }
    cancelFn = null
  }
  emit()
}

export function setRunProgress(progress: string): void {
  if (!state.active || state.progress === progress) return
  state = { ...state, progress }
  emit()
}

/** Worker/tools report honest-disclosure notes here; useToolRun appends
 *  them to the result note so sanitization/truncation is never silent. */
export function addRunNote(note: string): void {
  if (!note || state.notes.includes(note)) return
  state = { ...state, notes: [...state.notes, note] }
  emit()
}

export function takeRunNotes(): string[] {
  const notes = state.notes
  if (notes.length) {
    state = { ...state, notes: [] }
    emit()
  }
  return notes
}

export function cancelActiveRun(): void {
  cancelFn?.()
}

/** useToolRun registers its error clearer so changing the input file
 *  clears a stale run error in every tool (M8). */
export function registerClearRunError(fn: (() => void) | null): void {
  clearErrorFn = fn
}

export function clearRunError(): void {
  clearErrorFn?.()
}

// --- Source-file registry -------------------------------------------------
// Dropzone/FileChips record the current input files per tool. This powers
// duplicate detection across separate drops (M10) and source-derived
// download names for tools that return a generic filename (M9), without
// editing every tool.

export type SourceFileInfo = { name: string; size: number; lastModified: number }

const sourcesByTool = new Map<string, SourceFileInfo[]>()

export function registerSourceFiles(toolId: string | undefined, files: SourceFileInfo[]): void {
  if (!toolId) return
  sourcesByTool.set(toolId, files)
}

export function getSourceFiles(toolId: string | undefined): SourceFileInfo[] {
  if (!toolId) return []
  return sourcesByTool.get(toolId) ?? []
}

export function fileIdentity(f: SourceFileInfo): string {
  return `${f.name}\u0000${f.size}\u0000${f.lastModified}`
}
