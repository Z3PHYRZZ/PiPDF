/** Minimal, dependency-free XML parser for OOXML parts. */

export type XmlNode = {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  text: string
  /** Text and child elements interleaved in document order (for textOf). */
  order: (string | XmlNode)[]
  /** Resolved namespace URI (prefix choice is the writer's; the URI
   *  is the identity). Empty when undeclared. */
  ns: string
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return ENTITIES[code] ?? m
  })
}

function tagEnd(s: string, from: number): number {
  let quote = ''
  for (let i = from; i < s.length; i++) {
    const ch = s[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
  }
  return -1
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) {
    attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? '')
  }
  return attrs
}

/**
 * Parses XML. Malformed input (truncated, mismatched close tags,
 * unterminated constructs) is recorded into `errors` when provided, so
 * callers converting a main part can fail loudly instead of silently
 * converting a partial document. Without `errors` parsing is lenient.
 */
export function parseXml(input: string, errors?: string[]): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [], text: '', order: [], ns: '' }
  const stack: XmlNode[] = [root]
  // Namespace declarations in scope, parallel to the element stack.
  const nsStack: Map<string, string>[] = [new Map()]
  const MAX_DEPTH = 400
  const len = input.length
  let i = 0

  while (i < len) {
    const lt = input.indexOf('<', i)
    if (lt === -1) {
      const tail = decodeEntities(input.slice(i))
      stack[stack.length - 1].text += tail
      stack[stack.length - 1].order.push(tail)
      break
    }
    if (lt > i) {
      const chunk = decodeEntities(input.slice(i, lt))
      stack[stack.length - 1].text += chunk
      stack[stack.length - 1].order.push(chunk)
    }

    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4)
      if (end === -1) errors?.push('unterminated comment')
      i = end === -1 ? len : end + 3
      continue
    }
    if (input.startsWith('<![CDATA[', lt)) {
      const end = input.indexOf(']]>', lt + 9)
      if (end === -1) errors?.push('unterminated CDATA section')
      const chunk = input.slice(lt + 9, end === -1 ? len : end)
      stack[stack.length - 1].text += chunk
      stack[stack.length - 1].order.push(chunk)
      i = end === -1 ? len : end + 3
      continue
    }
    if (input.startsWith('<?', lt)) {
      const end = input.indexOf('?>', lt + 2)
      if (end === -1) errors?.push('unterminated processing instruction')
      i = end === -1 ? len : end + 2
      continue
    }
    if (input.startsWith('<!', lt)) {
      // DOCTYPE may carry an internal subset [...] with '>' inside.
      // Entities declared there are never expanded (no XXE/billion
      // laughs surface); unknown entities pass through literally.
      let end = lt + 2
      let bracketDepth = 0
      while (end < len) {
        if (input[end] === '[') bracketDepth++
        else if (input[end] === ']') bracketDepth--
        else if (input[end] === '>' && bracketDepth <= 0) break
        end++
      }
      if (end >= len) errors?.push('unterminated declaration')
      i = end >= len ? len : end + 1
      continue
    }

    const gt = tagEnd(input, lt + 1)
    if (gt === -1) {
      errors?.push('unterminated tag at end of part')
      break
    }
    const body = input.slice(lt + 1, gt).trim()
    i = gt + 1
    if (!body) continue

    if (body[0] === '/') {
      const closeName = body.slice(1).trim()
      if (stack.length > 1) {
        const open = stack.pop()!
        nsStack.pop()
        if (open.name !== closeName) {
          errors?.push(`mismatched close tag </${closeName}> for <${open.name}>`)
          // Resynchronise: if the close tag matches an ancestor, unwind to it.
          let k = stack.length - 1
          while (k > 0 && stack[k].name !== closeName) k--
          if (k > 0) {
            stack.length = k
            nsStack.length = k
          }
        }
      } else {
        errors?.push(`close tag </${closeName}> with no open element`)
      }
      continue
    }

    const selfClose = body.endsWith('/')
    const content = selfClose ? body.slice(0, -1).trimEnd() : body
    const nameEnd = content.search(/\s/)
    const name = nameEnd === -1 ? content : content.slice(0, nameEnd)
    const attrs = nameEnd === -1 ? {} : parseAttrs(content.slice(nameEnd))
    const nsMap = new Map(nsStack[nsStack.length - 1])
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'xmlns') nsMap.set('', v)
      else if (k.startsWith('xmlns:')) nsMap.set(k.slice(6), v)
    }
    const prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
    const node: XmlNode = { name, attrs, children: [], text: '', order: [], ns: nsMap.get(prefix) ?? '' }
    stack[stack.length - 1].children.push(node)
    stack[stack.length - 1].order.push(node)
    if (!selfClose) {
      if (stack.length > MAX_DEPTH) {
        // Pathological nesting must be a clean error, not a stack
        // overflow crash mid-conversion.
        errors?.push(`element nesting deeper than ${MAX_DEPTH} levels`)
      } else {
        stack.push(node)
        nsStack.push(nsMap)
      }
    }
  }

  if (stack.length > 1) {
    errors?.push(`truncated part: <${stack[stack.length - 1].name}> is never closed`)
  }
  return root
}

export function localName(name: string): string {
  const k = name.indexOf(':')
  return k === -1 ? name : name.slice(k + 1)
}

/** Attribute lookup by exact name, e.g. `r:id`. */
export function attrExact(node: XmlNode | undefined | null, name: string): string | undefined {
  return node ? node.attrs[name] : undefined
}

/**
 * Relationship id lookup: the prefixed attribute whose local name is
 * `id` (`r:id`, but also any other prefix bound to the relationships
 * namespace — prefix choice is the writer's, not the format's). The
 * unprefixed `id` attribute (e.g. on p:sldId) is a different attribute
 * and must not match.
 */
export function attrRelId(node: XmlNode | undefined | null): string | undefined {
  if (!node) return undefined
  for (const key of Object.keys(node.attrs)) {
    if (key.includes(':') && localName(key) === 'id') return node.attrs[key]
  }
  return undefined
}

/** Attribute lookup by local name, e.g. `val` matches `w:val`. */
export function attr(node: XmlNode | undefined | null, name: string): string | undefined {
  if (!node) return undefined
  if (name in node.attrs) return node.attrs[name]
  for (const key of Object.keys(node.attrs)) {
    if (localName(key) === name) return node.attrs[key]
  }
  return undefined
}

// Extension namespaces (w14/a14/p14/x14…) reuse local names from the
// main vocabularies. When both spellings are present the main-namespace
// element is the content; extension-only content is still returned.
const EXTENSION_NS = /schemas\.microsoft\.com\/office\/(word|drawing|powerpoint|excel)\/20\d\d/

function preferMainNamespace(nodes: XmlNode[]): XmlNode[] {
  if (nodes.length < 2) return nodes
  const main = nodes.filter((n) => !EXTENSION_NS.test(n.ns))
  return main.length ? main : nodes
}

export function child(node: XmlNode | undefined | null, name: string): XmlNode | undefined {
  if (!node) return undefined
  return preferMainNamespace(node.children.filter((c) => localName(c.name) === name))[0]
}

export function childrenOf(node: XmlNode | undefined | null, name: string): XmlNode[] {
  if (!node) return []
  return preferMainNamespace(node.children.filter((c) => localName(c.name) === name))
}

export function descendants(node: XmlNode | undefined | null, name: string): XmlNode[] {
  const out: XmlNode[] = []
  if (!node) return out
  // Iterative preorder: deeply nested parts must not overflow the stack.
  const stack: XmlNode[] = [...node.children].reverse()
  while (stack.length) {
    const n = stack.pop()!
    if (localName(n.name) === name) out.push(n)
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i])
  }
  return preferMainNamespace(out)
}

export function descendant(node: XmlNode | undefined | null, name: string): XmlNode | undefined {
  return descendants(node, name)[0]
}

/** Concatenated text of a node and all its descendants, in document order. */
export function textOf(node: XmlNode | undefined | null): string {
  if (!node) return ''
  let out = ''
  const stack: (string | XmlNode)[] = [...node.order].reverse()
  while (stack.length) {
    const part = stack.pop()!
    if (typeof part === 'string') out += part
    else for (let i = part.order.length - 1; i >= 0; i--) stack.push(part.order[i])
  }
  return out
}
