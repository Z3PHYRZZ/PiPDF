/** Minimal, dependency-free XML parser for OOXML parts. */

export type XmlNode = {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  text: string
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

export function parseXml(input: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [], text: '' }
  const stack: XmlNode[] = [root]
  const len = input.length
  let i = 0

  while (i < len) {
    const lt = input.indexOf('<', i)
    if (lt === -1) {
      stack[stack.length - 1].text += decodeEntities(input.slice(i))
      break
    }
    if (lt > i) stack[stack.length - 1].text += decodeEntities(input.slice(i, lt))

    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4)
      i = end === -1 ? len : end + 3
      continue
    }
    if (input.startsWith('<![CDATA[', lt)) {
      const end = input.indexOf(']]>', lt + 9)
      stack[stack.length - 1].text += input.slice(lt + 9, end === -1 ? len : end)
      i = end === -1 ? len : end + 3
      continue
    }
    if (input.startsWith('<?', lt)) {
      const end = input.indexOf('?>', lt + 2)
      i = end === -1 ? len : end + 2
      continue
    }
    if (input.startsWith('<!', lt)) {
      const end = input.indexOf('>', lt + 2)
      i = end === -1 ? len : end + 1
      continue
    }

    const gt = tagEnd(input, lt + 1)
    if (gt === -1) break
    const body = input.slice(lt + 1, gt).trim()
    i = gt + 1
    if (!body) continue

    if (body[0] === '/') {
      if (stack.length > 1) stack.pop()
      continue
    }

    const selfClose = body.endsWith('/')
    const content = selfClose ? body.slice(0, -1).trimEnd() : body
    const nameEnd = content.search(/\s/)
    const name = nameEnd === -1 ? content : content.slice(0, nameEnd)
    const attrs = nameEnd === -1 ? {} : parseAttrs(content.slice(nameEnd))
    const node: XmlNode = { name, attrs, children: [], text: '' }
    stack[stack.length - 1].children.push(node)
    if (!selfClose) stack.push(node)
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

/** Attribute lookup by local name, e.g. `val` matches `w:val`. */
export function attr(node: XmlNode | undefined | null, name: string): string | undefined {
  if (!node) return undefined
  if (name in node.attrs) return node.attrs[name]
  for (const key of Object.keys(node.attrs)) {
    if (localName(key) === name) return node.attrs[key]
  }
  return undefined
}

export function child(node: XmlNode | undefined | null, name: string): XmlNode | undefined {
  if (!node) return undefined
  for (const c of node.children) if (localName(c.name) === name) return c
  return undefined
}

export function childrenOf(node: XmlNode | undefined | null, name: string): XmlNode[] {
  if (!node) return []
  return node.children.filter((c) => localName(c.name) === name)
}

export function descendants(node: XmlNode | undefined | null, name: string): XmlNode[] {
  const out: XmlNode[] = []
  if (!node) return out
  const walk = (n: XmlNode) => {
    for (const c of n.children) {
      if (localName(c.name) === name) out.push(c)
      walk(c)
    }
  }
  walk(node)
  return out
}

export function descendant(node: XmlNode | undefined | null, name: string): XmlNode | undefined {
  if (!node) return undefined
  const stack: XmlNode[] = [...node.children].reverse()
  while (stack.length) {
    const n = stack.pop()!
    if (localName(n.name) === name) return n
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i])
  }
  return undefined
}

/** Concatenated text of a node and all its descendants. */
export function textOf(node: XmlNode | undefined | null): string {
  if (!node) return ''
  let out = ''
  const walk = (n: XmlNode) => {
    out += n.text
    for (const c of n.children) walk(c)
  }
  walk(node)
  return out
}
