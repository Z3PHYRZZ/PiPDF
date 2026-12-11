import type { WorkerTask, WorkerResponse } from '../workers/pdfWorker'

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, { resolve: (r: WorkerResponse) => void }>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/pdfWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<{ id: number } & WorkerResponse>) => {
      const { id, ...resp } = e.data
      const p = pending.get(id)
      if (p) {
        pending.delete(id)
        p.resolve(resp as WorkerResponse)
      }
    }
  }
  return worker
}

export function runTask(task: WorkerTask, transfer: Transferable[] = []): Promise<WorkerResponse> {
  const id = ++seq
  const w = getWorker()
  return new Promise<WorkerResponse>((resolve) => {
    pending.set(id, { resolve })
    w.postMessage({ id, task }, transfer)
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
