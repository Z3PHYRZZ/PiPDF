import JSZip from 'jszip'
import { attr, child, childrenOf, descendant, parseXml, textOf, type XmlNode } from './xml'
import type { CoreProps } from './render'

export type Rel = { id: string; type: string; target: string; external?: boolean }

/** Guardrails against zip bombs / pathological packages. Real Office
 *  files are orders of magnitude below these. */
export const MAX_ZIP_ENTRIES = 10000
export const MAX_UNCOMPRESSED_TOTAL = 512 * 1024 * 1024
export const MAX_PART_BYTES = 128 * 1024 * 1024

type ZipEntryMeta = { _data?: { uncompressedSize?: number } }

function entrySize(file: JSZip.JSZipObject): number | undefined {
  return (file as unknown as ZipEntryMeta)._data?.uncompressedSize
}

export async function openOoxml(bytes: Uint8Array): Promise<JSZip> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('Could not open the file — it is not a valid Office document.')
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir)
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error('This file contains too many parts to be a valid Office document.')
  }
  let total = 0
  for (const entry of entries) total += entrySize(entry) ?? 0
  if (total > MAX_UNCOMPRESSED_TOTAL) {
    throw new Error('This file expands to an unreasonable size and was refused.')
  }
  return zip
}

/** Part lookup tolerant of backslash names and case differences, both
 *  of which some generators produce. */
export function zipFile(zip: JSZip, path: string): JSZip.JSZipObject | null {
  const direct = zip.file(path) ?? zip.file(path.replace(/\//g, '\\'))
  if (direct) return direct
  const wanted = path.toLowerCase()
  for (const [name, file] of Object.entries(zip.files)) {
    if (!file.dir && name.replace(/\\/g, '/').toLowerCase() === wanted) return file
  }
  return null
}

function assertPartSize(file: JSZip.JSZipObject, path: string): void {
  const size = entrySize(file)
  if (size !== undefined && size > MAX_PART_BYTES) {
    throw new Error(`This file's ${path} part is unreasonably large and was refused.`)
  }
}

export async function readXml(
  zip: JSZip,
  path: string,
  opts: { strict?: boolean; label?: string } = {},
): Promise<XmlNode | null> {
  const file = zipFile(zip, path)
  if (!file) return null
  assertPartSize(file, path)
  let text: string
  try {
    text = await file.async('string')
  } catch {
    if (opts.strict) throw new Error(`This file's ${opts.label ?? path} part could not be read.`)
    return null
  }
  // UTF-16 parts (legal OOXML, written by some generators) decode as
  // NUL-riddled garbage through JSZip's UTF-8 string mode; detect the
  // BOM / NUL pattern and decode properly instead of converting air.
  if (text.charCodeAt(0) === 0xfffd || (text.length > 3 && text.charCodeAt(1) === 0 && text.charCodeAt(3) === 0)) {
    const bytes = await file.async('uint8array')
    const le = !(bytes[0] === 0xfe && bytes[1] === 0xff)
    text = new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(bytes)
  }
  const errors: string[] = []
  const doc = parseXml(text.replace(/^\uFEFF/, ''), errors)
  if (opts.strict && errors.length) {
    throw new Error(
      `This file's ${opts.label ?? path} part is damaged (${errors[0]}); refusing to convert a partial document.`,
    )
  }
  return doc
}

export async function readPartText(zip: JSZip, path: string): Promise<string | null> {
  const file = zipFile(zip, path)
  if (!file) return null
  assertPartSize(file, path)
  return await file.async('string')
}

export async function readPartBytes(zip: JSZip, path: string): Promise<Uint8Array | null> {
  const file = zipFile(zip, path)
  if (!file) return null
  assertPartSize(file, path)
  return await file.async('uint8array')
}

export function resolvePartPath(partPath: string, target: string): string {
  let decoded = target.replace(/\\/g, '/')
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // Keep the raw target; a literal % in a part name is legal.
  }
  target = decoded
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
    // External targets (linked images/files) are not parts in the zip;
    // keep them marked so callers can disclose the drop instead of
    // silently looking up a path that cannot exist.
    const external = node.attrs.TargetMode === 'External'
    map.set(id, {
      id,
      type: node.attrs.Type ?? '',
      target: external ? target : resolvePartPath(partPath, target),
      external,
    })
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

/** First relationship whose type ends with `suffix` (e.g. `/styles`). */
export function relByType(rels: Map<string, Rel>, suffix: string): Rel | undefined {
  for (const rel of rels.values()) if (rel.type.endsWith(suffix)) return rel
  return undefined
}

/** Document core properties (docProps/core.xml) for PDF metadata. */
export async function readCoreProps(zip: JSZip): Promise<CoreProps> {
  const props: CoreProps = {}
  const core = await readXml(zip, 'docProps/core.xml')
  if (core) {
    const text = (name: string) => textOf(descendant(core, name)).trim() || undefined
    props.title = text('title')
    props.author = text('creator') ?? text('lastModifiedBy')
    props.subject = text('subject') ?? text('category')
    props.language = text('language')
    const keywords = text('keywords')
    if (keywords) props.keywords = keywords.split(/[;,]/).map((k) => k.trim()).filter(Boolean)
    const created = text('created')
    const modified = text('modified')
    if (created) props.created = new Date(created)
    if (modified) props.modified = new Date(modified)
  }
  const app = await readXml(zip, 'docProps/app.xml')
  if (app) {
    const company = textOf(descendant(app, 'Company')).trim()
    const application = textOf(descendant(app, 'Application')).trim()
    if (application) props.creator = company ? `${application} (${company})` : application
    if (!props.title) props.title = textOf(descendant(app, 'Title')).trim() || undefined
  }
  return props
}

export type SniffedKind = 'docx' | 'pptx' | 'xlsx'

/**
 * Determines the Office kind from package contents ([Content_Types].xml
 * main-part content type, then package relationships), not the file
 * name: a renamed .xlsx or a macro-enabled .xlsm is still convertible.
 */
export async function sniffOfficeKind(zip: JSZip): Promise<SniffedKind | null> {
  const types = await readXml(zip, '[Content_Types].xml')
  if (types) {
    for (const override of descendantsOfTypes(types)) {
      const ct = (attr(override, 'ContentType') ?? '').toLowerCase()
      if (ct.includes('wordprocessingml.document') || ct.includes('wordprocessingml.template')) return 'docx'
      if (ct.includes('presentationml.presentation') || ct.includes('presentationml.template') || ct.includes('presentationml.slideshow')) return 'pptx'
      if (ct.includes('spreadsheetml.sheet') || ct.includes('spreadsheetml.template')) return 'xlsx'
    }
  }
  const main = await findOfficeDocumentPath(zip)
  if (main) {
    if (/word\//i.test(main) || /document\.xml$/i.test(main)) return 'docx'
    if (/ppt\//i.test(main) || /presentation\.xml$/i.test(main)) return 'pptx'
    if (/xl\//i.test(main) || /workbook\.xml$/i.test(main)) return 'xlsx'
  }
  if (zipFile(zip, 'word/document.xml')) return 'docx'
  if (zipFile(zip, 'ppt/presentation.xml')) return 'pptx'
  if (zipFile(zip, 'xl/workbook.xml')) return 'xlsx'
  return null
}

function descendantsOfTypes(types: XmlNode): XmlNode[] {
  const root = child(types, 'Types') ?? types
  return childrenOf(root, 'Override')
}

