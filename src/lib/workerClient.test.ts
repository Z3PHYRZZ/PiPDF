import { describe, expect, it, vi } from 'vitest'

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
  constructor() {
    FakeWorker.last = this
  }
}
vi.stubGlobal('Worker', FakeWorker)

describe('worker client failure handling', () => {
  it('runTask promise rejects when the worker errors', async () => {
    const { runTask } = await import('./workerClient')
    const pending = runTask({ type: 'metadata', file: new ArrayBuffer(8), meta: {} })
    const worker = FakeWorker.last
    expect(worker).toBeTruthy()
    worker?.onerror?.(new ErrorEvent('error', { message: 'boom' }))
    await expect(pending).rejects.toThrow(/boom|crashed/)
  })
})
