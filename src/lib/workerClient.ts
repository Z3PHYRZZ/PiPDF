import type { WorkerProgress, WorkerTask, WorkerResponse } from '../workers/pdfWorker'
import { describeError } from './errors'
import { addRunNote, setRunProgress } from './runState'

// One worker, one task at a time (M11): jobs queue FIFO on the client, so a
// queued job can be cancelled without killing the running one, memory peaks
// do not stack, and completion order is deterministic. A running job can
// still be cancelled/timed out by terminating and recreating the worker;
// queued jobs then proceed on the fresh worker instead of dying with it.

export class CancelledError extends Error {
  constructor() {
    super('Cancelled.')
    this.name = 'CancelledError'
  }
}

export class WorkerTimeoutError extends Error {
  constructor() {
    super(
      'That took too long and was stopped so the tab stays responsive. Try a smaller file, or split it into parts first.',
    )
    this.name = 'WorkerTimeoutError'
  }
}

/** Inactivity limit: progress messages reset it, so a long split that is
 *  visibly advancing is never killed; a hung worker is (M1). */
export const WORKER_TIMEOUT_MS = 5 * 60 * 1000

export type RunTaskOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  onProgress?: (p: WorkerProgress) => void
}

type Job = {
  id: number
  task: WorkerTask
  transfer: Transferable[]
  options: RunTaskOptions
  resolve: (r: WorkerResponse) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  onAbort: () => void
}

let worker: Worker | null = null
let seq = 0
let active: Job | null = null
const queue: Job[] = []

function killWorker(dead: Worker) {
  if (worker !== dead) return
  worker = null
  dead.onerror = null
  dead.onmessageerror = null
  dead.onmessage = null
  dead.terminate()
}

function settle(job: Job) {
  if (job.timer) clearTimeout(job.timer)
  job.timer = null
  job.options.signal?.removeEventListener('abort', job.onAbort)
  if (active === job) active = null
  const qi = queue.indexOf(job)
  if (qi >= 0) queue.splice(qi, 1)
}

function armTimeout(job: Job) {
  if (job.timer) clearTimeout(job.timer)
  const timeoutMs = job.options.timeoutMs ?? WORKER_TIMEOUT_MS
  if (!timeoutMs || timeoutMs <= 0) return
  job.timer = setTimeout(() => {
    const dead = worker
    settle(job)
    if (dead) killWorker(dead)
    job.reject(new WorkerTimeoutError())
    pump()
  }, timeoutMs)
}

function getWorker(): Worker {
  if (!worker) {
    const w = new Worker(new URL('../workers/pdfWorker.ts', import.meta.url), { type: 'module' })
    worker = w
    w.onmessage = (e: MessageEvent<{ id: number; progress?: WorkerProgress } & WorkerResponse>) => {
      const job = active
      if (!job || e.data.id !== job.id) return
      if (e.data.progress) {
        armTimeout(job) // progress = alive; reset the inactivity clock
        job.options.onProgress?.(e.data.progress)
        setRunProgress(e.data.progress.message)
        return
      }
      const { id: _id, ...resp } = e.data
      settle(job)
      if (resp.ok && resp.note) addRunNote(resp.note)
      job.resolve(resp as WorkerResponse)
      pump()
    }
    const onError = (message: string) => {
      // Only the worker that emitted the error may trigger recovery; a late
      // error from an already-replaced worker must be ignored.
      if (worker !== w) return
      const job = active
      killWorker(w)
      if (job) {
        settle(job)
        job.reject(new Error(message))
      }
      pump()
    }
    w.onerror = (e) => onError(e.message || 'The PDF engine crashed. Try again.')
    w.onmessageerror = () => onError('The PDF engine returned an unreadable message. Try again.')
  }
  return worker
}

/** Input buffers are transferred (detached), not cloned (M3). Every caller
 *  reads fresh bytes from its File per run, so detaching is safe; do not
 *  reuse a task's buffers after runTask. */
function collectTransfer(task: WorkerTask, explicit: Transferable[]): Transferable[] {
  if (explicit.length) return explicit
  const out: Transferable[] = []
  const t = task as unknown as Record<string, unknown>
  for (const key of ['file', 'image']) {
    if (t[key] instanceof ArrayBuffer) out.push(t[key] as ArrayBuffer)
  }
  for (const key of ['files', 'images']) {
    if (Array.isArray(t[key])) {
      for (const buf of t[key] as unknown[]) {
        if (buf instanceof ArrayBuffer) out.push(buf)
      }
    }
  }
  return out
}

function pump() {
  if (active || !queue.length) return
  const job = queue.shift()!
  if (job.options.signal?.aborted) {
    settle(job)
    job.reject(new CancelledError())
    pump()
    return
  }
  active = job
  const w = getWorker()
  armTimeout(job)
  try {
    w.postMessage({ id: job.id, task: job.task }, job.transfer)
  } catch (e) {
    // A synchronous postMessage throw (DataCloneError, detached buffer)
    // leaves the worker in an unknown state: terminate it, reject this
    // job, and let queued jobs proceed on a fresh worker (M2).
    settle(job)
    killWorker(w)
    job.reject(e instanceof Error ? e : new Error(String(e)))
    pump()
  }
}

export function runTask(
  task: WorkerTask,
  transfer: Transferable[] = [],
  signalOrOptions?: AbortSignal | RunTaskOptions,
): Promise<WorkerResponse> {
  const options: RunTaskOptions =
    signalOrOptions && 'aborted' in signalOrOptions
      ? { signal: signalOrOptions as AbortSignal }
      : (signalOrOptions ?? {})
  if (options.signal?.aborted) return Promise.reject(new CancelledError())
  return new Promise<WorkerResponse>((resolve, reject) => {
    const job: Job = {
      id: ++seq,
      task,
      transfer: collectTransfer(task, transfer),
      options,
      resolve,
      reject,
      timer: null,
      onAbort: () => {
        if (active === job) {
          // Real cancellation: the worker has no per-task interrupt, so it
          // is terminated and lazily recreated for the next job.
          const dead = worker
          settle(job)
          if (dead) killWorker(dead)
          reject(new CancelledError())
          pump()
        } else {
          // Still queued: just drop it, the running job is untouched.
          settle(job)
          reject(new CancelledError())
        }
      },
    }
    options.signal?.addEventListener('abort', job.onAbort, { once: true })
    queue.push(job)
    pump()
  })
}

export async function runPdfTask(
  task: WorkerTask,
  transfer: Transferable[] = [],
  signalOrOptions?: AbortSignal | RunTaskOptions,
): Promise<Uint8Array> {
  const resp = await runTask(task, transfer, signalOrOptions)
  if (!resp.ok) throw new Error(describeError(resp.error))
  if (!(resp.result instanceof Uint8Array)) {
    throw new Error('The PDF engine returned an unexpected result instead of a PDF. Try again.')
  }
  if (!resp.result.length) {
    throw new Error('The PDF engine produced an empty file, so there is nothing to download.')
  }
  return resp.result
}

/** Split into groups in one worker call: the file is transferred and parsed
 *  once, all parts come back together (M3). */
export async function splitGroups(
  file: ArrayBuffer,
  groups: number[][],
  signal?: AbortSignal,
): Promise<Uint8Array[]> {
  const nonEmpty = groups.filter((g) => g.length)
  if (!nonEmpty.length) throw new Error('No pages were selected to split out.')
  const resp = await runTask({ type: 'split', file, groups: nonEmpty }, [], signal)
  if (!resp.ok) throw new Error(describeError(resp.error))
  if (!Array.isArray(resp.result) || resp.result.length !== nonEmpty.length) {
    throw new Error('The PDF engine returned an unexpected result instead of the split parts. Try again.')
  }
  for (const part of resp.result) {
    if (!(part instanceof Uint8Array) || !part.length) {
      throw new Error('Splitting produced an empty part, so there is nothing to download.')
    }
  }
  return resp.result
}
