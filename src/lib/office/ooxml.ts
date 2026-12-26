import JSZip from 'jszip'
import { parseXml, type XmlNode } from './xml'

export type Rel = { id: string; type: string; target: string }

export async function openOoxml(bytes: Uint8Array): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('Could not open the file — it is not a valid Office document.')
  }
}

export async function readXml(zip: JSZip, path: string): Promise<XmlNode | null> {
  const file = zip.file(path)
  if (!file) return null
  try {
    return parseXml(await file.async('string'))
  } catch {
    return null
  }
}

export async function readPartText(zip: JSZip, path: string): Promise<string | null> {
  const file = zip.file(path)
  if (!file) return null
  return await file.async('string')
}

export async function readPartBytes(zip: JSZip, path: string): Promise<Uint8Array | null> {
  const file = zip.file(path)
  if (!file) return null
  return await file.async('uint8array')
}

export function resolvePartPath(partPath: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const base = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : ''
  const parts = (base ? base.split('/') : []).concat(target.split('/'))
  const out: string[] = []
  for (const p of parts) {
    if (!p || p === '.') continue
    if (p === '..') out.pop()
    else out.push(p)
  }
  return out.join('/')
}

/** Relationships for a part, with targets resolved to zip paths. */
export async function readRels(zip: JSZip, partPath: string): Promise<Map<string, Rel>> {
  const idx = partPath.lastIndexOf('/')
  const relsPath =
    idx === -1 ? `_rels/${partPath}.rels` : `${partPath.slice(0, idx)}/_rels/${partPath.slice(idx + 1)}.rels`
  const doc = await readXml(zip, relsPath)
  const map = new Map<string, Rel>()
  if (!doc) return map
  let cursor: XmlNode | undefined = doc
  while (cursor && cursor.name !== 'Relationships') cursor = cursor.children[0]
  if (!cursor) return map
  for (const node of cursor.children) {
    const id = node.attrs.Id
    const target = node.attrs.Target
    if (!id || !target) continue
    map.set(id, { id, type: node.attrs.Type ?? '', target: resolvePartPath(partPath, target) })
  }
  return map
}

/** Finds the main document part via the package-level relationships. */
export async function findOfficeDocumentPath(zip: JSZip): Promise<string | null> {
  const rels = await readRels(zip, '')
  for (const rel of rels.values()) {
    if (rel.type.endsWith('/officeDocument')) return rel.target
  }
  return null
}

export const EMU_PER_PT = 12700
