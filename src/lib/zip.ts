import JSZip from 'jszip'
import { downloadBlob } from './pdf'

export type ZipEntry = { name: string; data: Uint8Array | Blob | string }

export async function zipAndDownload(entries: ZipEntry[], zipName: string): Promise<Blob> {
  const zip = new JSZip()
  for (const e of entries) {
    zip.file(e.name, e.data as any)
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
  downloadBlob(blob, zipName)
  return blob
}
