/**
 * Camera acquisition with a bounded wait that cannot leak the stream.
 *
 * getUserMedia cannot be cancelled, and a bare Promise.race timeout
 * abandons it: if the user grants permission after the timeout, the late
 * stream resolves into nobody, its tracks never stop, and the camera
 * stays on with no preview and no Stop button. Here the pending request
 * is tracked: a stream that arrives after timeout or cancel() is stopped
 * immediately, and the caller only ever receives a stream it owns.
 */

export type CameraRequest = {
  promise: Promise<MediaStream>
  /** Abandon the request; a late-arriving stream is stopped, not leaked. */
  cancel: () => void
}

export function requestCameraStream(
  getUserMedia: () => Promise<MediaStream>,
  timeoutMs = 8000,
): CameraRequest {
  let settled = false
  let rejectPromise: (error: Error) => void = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined

  const promise = new Promise<MediaStream>((resolve, reject) => {
    rejectPromise = reject
    timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(
        new Error(
          `Camera request timed out. No device answered within ${Math.round(timeoutMs / 1000)} seconds.`,
        ),
      )
    }, timeoutMs)

    let pending: Promise<MediaStream>
    try {
      pending = getUserMedia()
    } catch (e) {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
      return
    }
    pending.then(
      (stream) => {
        if (settled) {
          // Timed out or cancelled while permission was pending: the
          // caller has moved on, so stop the tracks instead of leaking.
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(stream)
      },
      (e) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(e instanceof Error ? e : new Error(String(e)))
      },
    )
  })

  return {
    promise,
    cancel: () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rejectPromise(new Error('Camera request cancelled.'))
    },
  }
}

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => t.stop())
}
