import type { WorkerTask, WorkerResponse } from '../workers/pdfWorker'

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>()

function failAll(dead: Worker, message: string) {
  // Only the worker that emitted the error may trigger recovery; a late
  // error from an already-replaced worker must be ignored.
  if (worker !== dead) return
  worker = null
  const jobs = [...pending.values()]
  pending.clear()
  for (const p of jobs) p.reject(new Error(message))
  dead.onerror = null
  dead.onmessageerror = null
  dead.onmessage = null
  dead.terminate()
}

function getWorker(): Worker {
  if (!worker) {
    const w = new Worker(new URL('../workers/pdfWorker.ts', import.meta.url), { type: 'module' })
    worker = w
    w.onmessage = (e: MessageEvent<{ id: number } & WorkerResponse>) => {
      const { id, ...resp } = e.data
      const p = pending.get(id)
      if (p) {
        pending.delete(id)
        p.resolve(resp as WorkerResponse)
      }
    }
    w.onerror = (e) => {
      failAll(w, e.message || 'The PDF engine crashed. Try again.')
    }
    w.onmessageerror = () => {
      failAll(w, 'The PDF engine returned an unreadable message. Try again.')
    }
  }
  return worker
}

export function runTask(task: WorkerTask, transfer: Transferable[] = []): Promise<WorkerResponse> {
  const id = ++seq
  const w = getWorker()
  return new Promise<WorkerResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    try {
      w.postMessage({ id, task }, transfer)
    } catch (e) {
      pending.delete(id)
      if (worker === w) worker = null
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

export async function runPdfTask(task: WorkerTask, transfer: Transferable[] = []): Promise<Uint8Array> {
  const resp = await runTask(task, transfer)
  if (!resp.ok) throw new Error(resp.error)
  if (resp.result instanceof Uint8Array) return resp.result
  return new Uint8Array()
}

export async function runMetaTask(task: WorkerTask): Promise<Record<string, string>> {
  const resp = await runTask(task)
  if (!resp.ok) throw new Error(resp.error)
  if (resp.result instanceof Uint8Array) return {}
  return resp.result
}

/** Split into groups; single group returns one PDF. */
export async function splitGroups(file: ArrayBuffer, groups: number[][]): Promise<Uint8Array[]> {
  const out: Uint8Array[] = []
  for (const g of groups) {
    if (!g.length) continue
    out.push(await runPdfTask({ type: 'split', file, groups: [g] }))
  }
  return out
}
