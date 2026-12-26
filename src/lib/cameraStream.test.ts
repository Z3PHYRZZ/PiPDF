import { describe, expect, it, vi } from 'vitest'
import { requestCameraStream } from './cameraStream'

function fakeStream() {
  const track = { stop: vi.fn() }
  return {
    stream: { getTracks: () => [track] } as unknown as MediaStream,
    track,
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('requestCameraStream', () => {
  it('resolves with the stream when permission is granted in time', async () => {
    const { stream, track } = fakeStream()
    const request = requestCameraStream(async () => stream, 1000)
    await expect(request.promise).resolves.toBe(stream)
    expect(track.stop).not.toHaveBeenCalled()
  })

  it('stops a stream that arrives after the timeout instead of leaking it', async () => {
    const { stream, track } = fakeStream()
    const request = requestCameraStream(
      () => sleep(40).then(() => stream),
      10,
    )
    await expect(request.promise).rejects.toThrow(/timed out/)
    await sleep(60)
    // The late grant was stopped: camera does not stay on with no UI.
    expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('stops a stream that arrives after cancel() (unmount while pending)', async () => {
    const { stream, track } = fakeStream()
    const request = requestCameraStream(
      () => sleep(30).then(() => stream),
      1000,
    )
    request.cancel()
    await expect(request.promise).rejects.toThrow(/cancelled/)
    await sleep(50)
    expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('propagates permission denial', async () => {
    const denied = new Error('denied')
    denied.name = 'NotAllowedError'
    const request = requestCameraStream(async () => {
      throw denied
    }, 1000)
    await expect(request.promise).rejects.toBe(denied)
  })

  it('cancel after a successful grant does not stop the owned stream', async () => {
    const { stream, track } = fakeStream()
    const request = requestCameraStream(async () => stream, 1000)
    await expect(request.promise).resolves.toBe(stream)
    request.cancel()
    await sleep(10)
    expect(track.stop).not.toHaveBeenCalled()
  })
})
