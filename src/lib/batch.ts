// Batch conversion that keeps finished work (H7): one bad file must not
// discard the files that already converted. Callers offer the successes and
// name the failures in the result note.
import { describeError } from './errors'

export type BatchFailure<T> = { item: T; name: string; reason: string }
export type BatchResult<T, R> = {
  successes: { item: T; value: R }[]
  failures: BatchFailure<T>[]
}

export async function runBatch<T, R>(
  items: T[],
  nameOf: (item: T) => string,
  convert: (item: T, index: number) => Promise<R>,
  onProgress?: (index: number, total: number, item: T) => void,
): Promise<BatchResult<T, R>> {
  const successes: { item: T; value: R }[] = []
  const failures: BatchFailure<T>[] = []
  for (let i = 0; i < items.length; i++) {
    onProgress?.(i, items.length, items[i])
    try {
      successes.push({ item: items[i], value: await convert(items[i], i) })
    } catch (e) {
      failures.push({ item: items[i], name: nameOf(items[i]), reason: describeError(e) })
    }
  }
  return { successes, failures }
}

/** "2 failed: a.docx (reason), b.xlsx (reason)" for result notes. */
export function failureNote(failures: { name: string; reason: string }[]): string {
  if (!failures.length) return ''
  const list = failures.map((f) => `${f.name} (${f.reason})`).join(', ')
  return `${failures.length} file${failures.length === 1 ? '' : 's'} failed and ${failures.length === 1 ? 'was' : 'were'} left out: ${list}`
}
