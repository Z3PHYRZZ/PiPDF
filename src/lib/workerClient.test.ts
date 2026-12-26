import { beforeEach, describe, expect, it, vi } from 'vitest'

// runTask creates a real Worker; in Node/vitest we test the failure path by
// asserting the API shape: worker.onerror/onmessageerror must reject pending
// jobs. The client code is small, so we test the observable contract with a
// mocked Worker.
class FakeWorker {
  static last: FakeWorker | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: ErrorEvent) => void) | null = null
  onmessageerror: ((e: MessageEvent) => void) | null = null
  postMessage = vi.fn()
  terminate = vi.fn()
  constructor() {
    FakeWorker.last = this
  }
}
vi.stubGlobal('Worker', FakeWorker)
// Node has no DOM ErrorEvent; stub the shape workerClient reads (message).
if (typeof globalThis.ErrorEvent === 'undefined') {
  class FakeErrorEvent extends Event {
    message: string
    constructor(type: string, init?: { message?: string }) {
      super(type)
      this.message = init?.message ?? ''
    }
  }
  vi.stubGlobal('ErrorEvent', FakeErrorEvent)
}

beforeEach(() => {
  vi.resetModules()
  FakeWorker.last = null
})

describe('worker client failure handling', () => {
  it('a late error from a replaced worker does not reject new jobs', async () => {
    const { runTask } = await import('./workerClient')
    const first = runTask({ type: 'metadata', file: new ArrayBuffer(8), meta: {} })
    const dead = FakeWorker.last!
    // Save the handler: failAll nulls dead.onerror, so invoking the saved
    // reference is the only way the late-error guard is actually exercised.
    const deadOnError = dead.onerror!
    deadOnError(new ErrorEvent('error', { message: 'boom' }))
    await expect(first).rejects.toThrow(/boom|crashed/)
    // replacement worker
    const second = runTask({ type: 'metadata', file: new ArrayBuffer(8), meta: {} })
    const replacement = FakeWorker.last!
    expect(replacement).not.toBe(dead)
    // the dead worker fires again late
    deadOnError(new ErrorEvent('error', { message: 'late boom' }))
    // the replacement job must still be pending, not rejected
    const verdict = await Promise.race([
      second.then(() => 'resolved'),
      new Promise((r) => setTimeout(() => r('pending'), 100)),
    ])
    expect(verdict).toBe('pending')
  })

  it('runTask promise rejects when the worker errors', async () => {
    const { runTask } = await import('./workerClient')
    const pending = runTask({ type: 'metadata', file: new ArrayBuffer(8), meta: {} })
    const worker = FakeWorker.last
    expect(worker).toBeTruthy()
    worker?.onerror?.(new ErrorEvent('error', { message: 'boom' }))
    await expect(pending).rejects.toThrow(/boom|crashed/)
    expect(worker?.terminate).toHaveBeenCalled()
  })
})
