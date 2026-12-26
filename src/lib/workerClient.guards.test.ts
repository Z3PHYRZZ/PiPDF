import { beforeEach, describe, expect, it, vi } from 'vitest'

// FakeWorker whose response is scripted per test via FakeWorker.respond.
class FakeWorker {
  static instances: FakeWorker[] = []
  static respond: ((task: any) => any) | null = null
  static throwOnPost = 0
  onmessage: ((e: any) => void) | null = null
  onerror: ((e: any) => void) | null = null
  onmessageerror: ((e: any) => void) | null = null
  terminate = vi.fn()
  posted: { id: number; task: any; transfer?: any[] }[] = []
  constructor() {
    FakeWorker.instances.push(this)
  }
  static get last() {
    return FakeWorker.instances[FakeWorker.instances.length - 1]
  }
  postMessage(msg: { id: number; task: any }, transfer?: any[]) {
    if (FakeWorker.throwOnPost > 0) { FakeWorker.throwOnPost--; throw new Error('DataCloneError') }
    this.posted.push({ ...msg, transfer })
    const resp = FakeWorker.respond?.(msg.task)
    if (resp !== undefined) {
      queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, ...resp } }))
    }
  }
}

beforeEach(() => {
  vi.resetModules()
  FakeWorker.instances = []
  FakeWorker.respond = null
  FakeWorker.throwOnPost = 0
  vi.stubGlobal('Worker', FakeWorker)
})

const metaTask = () => ({ type: 'metadata', file: new ArrayBuffer(8), meta: {} }) as any

describe('workerClient empty/type guards (H11)', () => {
  it('runPdfTask throws on a record result and on 0 bytes instead of returning empty', async () => {
    const { runPdfTask } = await import('./workerClient')
    FakeWorker.respond = () => ({ ok: true, result: { title: 'x' } })
    await expect(runPdfTask(metaTask())).rejects.toThrow(/unexpected result/)
    FakeWorker.respond = () => ({ ok: true, result: new Uint8Array() })
    await expect(runPdfTask(metaTask())).rejects.toThrow(/empty file/)
    FakeWorker.respond = () => ({ ok: true, result: new Uint8Array([1, 2]) })
    await expect(runPdfTask(metaTask())).resolves.toEqual(new Uint8Array([1, 2]))
  })
  it('splitGroups throws on no groups and validates part count', async () => {
    const { splitGroups } = await import('./workerClient')
    await expect(splitGroups(new ArrayBuffer(8), [[], []])).rejects.toThrow(/No pages/)
    FakeWorker.respond = () => ({ ok: true, result: [new Uint8Array([1])] })
    await expect(splitGroups(new ArrayBuffer(8), [[1], [2]])).rejects.toThrow(/unexpected result/)
    FakeWorker.respond = () => ({ ok: true, result: [new Uint8Array([1]), new Uint8Array([2])] })
    await expect(splitGroups(new ArrayBuffer(8), [[1], [2]])).resolves.toHaveLength(2)
  })
  it('worker errors are mapped to human messages', async () => {
    const { runPdfTask } = await import('./workerClient')
    FakeWorker.respond = () => ({
      ok: false,
      error: 'Expected instance of PDFDict, but got instance of undefined',
    })
    await expect(runPdfTask(metaTask())).rejects.toThrow(/password-protected.*Unlock/)
  })
})

describe('workerClient queue, transfer, timeout, cancellation (M1/M3/M11)', () => {
  it('input buffers are transferred, not cloned', async () => {
    const { runTask } = await import('./workerClient')
    FakeWorker.respond = () => ({ ok: true, result: {} })
    const task = metaTask()
    await runTask(task)
    expect(FakeWorker.last.posted[0].transfer).toEqual([task.file])
  })

  it('jobs run one at a time in FIFO order', async () => {
    const { runTask } = await import('./workerClient')
    const first = runTask(metaTask()) // never responds yet
    const second = runTask(metaTask())
    const w = FakeWorker.last
    expect(w.posted).toHaveLength(1)
    // Complete the first; the second is dispatched only then.
    w.onmessage?.({ data: { id: w.posted[0].id, ok: true, result: {} } })
    await expect(first).resolves.toMatchObject({ ok: true })
    expect(w.posted).toHaveLength(2)
    w.onmessage?.({ data: { id: w.posted[1].id, ok: true, result: {} } })
    await expect(second).resolves.toMatchObject({ ok: true })
  })

  it('cancelling a queued job leaves the running job and worker untouched', async () => {
    const { runTask } = await import('./workerClient')
    const first = runTask(metaTask())
    const controller = new AbortController()
    const second = runTask(metaTask(), [], controller.signal)
    const w = FakeWorker.last
    controller.abort()
    await expect(second).rejects.toThrow(/Cancelled/)
    expect(w.terminate).not.toHaveBeenCalled()
    w.onmessage?.({ data: { id: w.posted[0].id, ok: true, result: {} } })
    await expect(first).resolves.toMatchObject({ ok: true })
  })

  it('abort of the running job terminates the worker; queued jobs proceed fresh', async () => {
    const { runTask } = await import('./workerClient')
    const controller = new AbortController()
    const first = runTask(metaTask(), [], controller.signal)
    const second = runTask(metaTask())
    const dead = FakeWorker.last
    controller.abort()
    await expect(first).rejects.toThrow(/Cancelled/)
    expect(dead.terminate).toHaveBeenCalled()
    const fresh = FakeWorker.last
    expect(fresh).not.toBe(dead)
    expect(fresh.posted).toHaveLength(1)
    fresh.onmessage?.({ data: { id: fresh.posted[0].id, ok: true, result: {} } })
    await expect(second).resolves.toMatchObject({ ok: true })
  })

  it('a hung job times out, terminates the worker, and queued jobs proceed', async () => {
    const { runTask } = await import('./workerClient')
    const first = runTask(metaTask(), [], { timeoutMs: 30 })
    const second = runTask(metaTask())
    const dead = FakeWorker.last
    await expect(first).rejects.toThrow(/took too long/)
    expect(dead.terminate).toHaveBeenCalled()
    const fresh = FakeWorker.last
    expect(fresh).not.toBe(dead)
    fresh.onmessage?.({ data: { id: fresh.posted[0].id, ok: true, result: {} } })
    await expect(second).resolves.toMatchObject({ ok: true })
  })

  it('progress messages reset the timeout and reach onProgress', async () => {
    const { runTask } = await import('./workerClient')
    const seen: string[] = []
    const job = runTask(metaTask(), [], {
      timeoutMs: 60,
      onProgress: (p) => seen.push(p.message),
    })
    const w = FakeWorker.last
    await new Promise((r) => setTimeout(r, 40))
    w.onmessage?.({ data: { id: w.posted[0].id, progress: { message: 'part 1', done: 1, total: 2 } } })
    await new Promise((r) => setTimeout(r, 40)) // past original deadline
    w.onmessage?.({ data: { id: w.posted[0].id, ok: true, result: {}, note: 'a note' } })
    await expect(job).resolves.toMatchObject({ ok: true, note: 'a note' })
    expect(seen).toEqual(['part 1'])
    const { takeRunNotes } = await import('./runState')
    expect(takeRunNotes()).toEqual(['a note'])
  })

  it('postMessage throw rejects that job, terminates, next job proceeds (M2)', async () => {
    const { runTask } = await import('./workerClient')
    const first = runTask(metaTask())
    const second = runTask(metaTask()) // queued behind first
    const w = FakeWorker.last
    FakeWorker.throwOnPost = 1 // dispatching the second job will throw
    w.onmessage?.({ data: { id: w.posted[0].id, ok: true, result: {} } })
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(second).rejects.toThrow(/DataCloneError/)
    expect(w.terminate).toHaveBeenCalled()
    // A later job gets a fresh worker and runs normally — nothing hangs.
    FakeWorker.respond = () => ({ ok: true, result: {} })
    await expect(runTask(metaTask())).resolves.toMatchObject({ ok: true })
    expect(FakeWorker.last).not.toBe(w)
  })
})
