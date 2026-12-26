import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { parseXml, attr, child, textOf } from './xml'
import { docxToPdf } from './docx'
import { pptxToPdf } from './pptx'
import { xlsxToPdf } from './xlsx'
import { mergePdfs, officeKind } from './convert'
import { extractPdf } from '../docx/extract'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGM4YWREEmIY1TCqYfhqAAAUBCwQ4b89uwAAAABJRU5ErkJggg==',
  'base64',
)

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const S_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'

async function extractText(bytes: Uint8Array): Promise<{ pages: number; text: string[]; widths: number[]; heights: number[] }> {
  const pages = await extractPdf(bytes)
  return {
    pages: pages.length,
    text: pages.map((p) => p.lines.map((l) => l.text).join('\n')),
    widths: pages.map((p) => p.width),
    heights: pages.map((p) => p.height),
  }
}

async function docxFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    '_rels/.rels',
    `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
  )
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${A_NS}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly Report</w:t></w:r></w:p>
        <w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:rPr><w:b/><w:sz w:val="24"/></w:rPr><w:t>bold</w:t></w:r><w:r><w:t xml:space="preserve"> world, this paragraph keeps going with enough words that it must wrap onto more than one line across the page.</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Second item</w:t></w:r></w:p>
        <w:tbl>
          <w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr>
          <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
          <w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Qty</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Apples</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
        <w:p><w:r><w:t>Before break</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t>After break</w:t></w:r></w:p>
        <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
      </w:body>
    </w:document>`,
  )
  zip.file(
    'word/styles.xml',
    `<w:styles xmlns:w="${W_NS}">
      <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
    </w:styles>`,
  )
  zip.file(
    'word/numbering.xml',
    `<w:numbering xmlns:w="${W_NS}">
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    </w:numbering>`,
  )
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdImg" Type="${R_NS}/image" Target="media/pixel.png"/></Relationships>`,
  )
  zip.file('word/media/pixel.png', PNG)
  return await zip.generateAsync({ type: 'uint8array' })
}

async function pptxFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    'ppt/presentation.xml',
    `<p:presentation xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}">
      <p:sldSz cx="9144000" cy="6858000"/>
      <p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst>
    </p:presentation>`,
  )
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}">
      <Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/>
      <Relationship Id="rId3" Type="${R_NS}/slide" Target="slides/slide2.xml"/>
    </Relationships>`,
  )
  zip.file(
    'ppt/slides/slide1.xml',
    `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}">
      <p:cSld>
        <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>
        <p:spTree>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="1" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="609600" y="457200"/><a:ext cx="7620000" cy="914400"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="4000" b="1"/><a:t>Slide Title</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="609600" y="1828800"/><a:ext cx="7620000" cy="1828800"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Point one</a:t></a:r></a:p><a:p><a:r><a:t>Point two</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:pic>
            <p:nvPicPr><p:cNvPr id="3" name="Pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
            <p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill>
            <p:spPr><a:xfrm><a:off x="609600" y="4000000"/><a:ext cx="1828800" cy="1828800"/></a:xfrm></p:spPr>
          </p:pic>
        </p:spTree>
      </p:cSld>
    </p:sld>`,
  )
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdImg" Type="${R_NS}/image" Target="../media/pixel.png"/></Relationships>`,
  )
  zip.file('ppt/media/pixel.png', PNG)
  zip.file(
    'ppt/slides/slide2.xml',
    `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}">
      <p:cSld><p:spTree>
        <p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="609600" y="914400"/><a:ext cx="6000000" cy="2000000"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblGrid><a:gridCol w="3000000"/><a:gridCol w="3000000"/></a:tblGrid>
              <a:tr h="400000">
                <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Region</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Sales</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
              </a:tr>
              <a:tr h="400000">
                <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>North</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
                <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>42</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
              </a:tr>
            </a:tbl>
          </a:graphicData></a:graphic>
        </p:graphicFrame>
      </p:spTree></p:cSld>
    </p:sld>`,
  )
  return await zip.generateAsync({ type: 'uint8array' })
}

async function xlsxFixture(extraSheet = false): Promise<Uint8Array> {
  const zip = new JSZip()
  const sheets =
    `<sheet name="Sales" sheetId="1" r:id="rId1"/>` + (extraSheet ? `<sheet name="Wide" sheetId="2" r:id="rId2"/>` : '')
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets>${sheets}</sheets></workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}">
      <Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/>
      ${extraSheet ? `<Relationship Id="rId2" Type="${R_NS}/worksheet" Target="worksheets/sheet2.xml"/>` : ''}
    </Relationships>`,
  )
  zip.file(
    'xl/sharedStrings.xml',
    `<sst xmlns="${S_NS}" count="4" uniqueCount="4"><si><t>Name</t></si><si><t>Qty</t></si><si><t>Apple</t></si><si><t>3</t></si></sst>`,
  )
  zip.file(
    'xl/styles.xml',
    `<styleSheet xmlns="${S_NS}">
      <fonts count="2"><font/><font><b/></font></fonts>
      <cellXfs count="3"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/><xf numFmtId="14" fontId="0"/></cellXfs>
    </styleSheet>`,
  )
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="${S_NS}"><sheetData>
      <row r="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s" s="1"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>3</v></c></row>
      <row r="3"><c r="A3" s="2"><v>45000</v></c></row>
      <row r="4"><c r="A4" t="inlineStr"><is><t>Merged note</t></is></c></row>
    </sheetData>
    <mergeCells><mergeCell ref="A4:B4"/></mergeCells></worksheet>`,
  )
  if (extraSheet) {
    const colName = (n: number) => {
      let s = ''
      let x = n + 1
      while (x > 0) {
        const m = (x - 1) % 26
        s = String.fromCharCode(65 + m) + s
        x = Math.floor((x - 1) / 26)
      }
      return s
    }
    const wideCells = Array.from(
      { length: 40 },
      (_, i) => `<c r="${colName(i)}1" t="inlineStr"><is><t>Column ${i + 1}</t></is></c>`,
    ).join('')
    zip.file('xl/worksheets/sheet2.xml', `<worksheet xmlns="${S_NS}"><sheetData><row r="1">${wideCells}</row></sheetData></worksheet>`)
  }
  return await zip.generateAsync({ type: 'uint8array' })
}

describe('parseXml', () => {
  it('parses nested elements, attributes, self-closing tags and entities', () => {
    const root = parseXml(
      `<?xml version="1.0"?><!-- c --><w:root xmlns:w="x"><w:item w:val="a&amp;b" ok="1"/><w:item w:val="&lt;2&gt;"><w:t>Hi</w:t></w:item></w:root>`,
    )
    const node = root.children[0]
    expect(node.name).toBe('w:root')
    expect(node.children).toHaveLength(2)
    expect(attr(node.children[0], 'val')).toBe('a&b')
    expect(attr(node.children[1], 'val')).toBe('<2>')
    expect(textOf(child(node.children[1], 't'))).toBe('Hi')
  })
})

describe('docxToPdf', () => {
  it('builds headings, lists, tables, page breaks and images', async () => {
    const out = await docxToPdf(await docxFixture())
    expect(out.pages).toBe(2)
    const pdf = await PDFDocument.load(out.bytes)
    expect(pdf.getPageCount()).toBe(2)

    const { text } = await extractText(out.bytes)
    expect(text[0]).toContain('Quarterly Report')
    expect(text[0]).toContain('Hello')
    expect(text[0]).toContain('bold')
    expect(text[0]).toContain('world')
    expect(text[0]).toContain('1. First item')
    expect(text[0]).toContain('Apples')
    expect(text[0]).toContain('Before break')
    expect(text[0]).not.toContain('After break')
    expect(text[1]).toContain('After break')
  })

  it('throws a clear error for a non-Office file', async () => {
    await expect(docxToPdf(new Uint8Array([1, 2, 3]))).rejects.toThrow(/not a valid Office document/)
  })
})

describe('pptxToPdf', () => {
  it('renders slides at the presentation aspect, with text, pictures and tables', async () => {
    const out = await pptxToPdf(await pptxFixture())
    expect(out.pages).toBe(2)
    const { text, widths, heights } = await extractText(out.bytes)
    expect(widths[0]).toBeCloseTo(720, 0)
    expect(heights[0]).toBeCloseTo(540, 0)
    expect(text[0]).toContain('Slide Title')
    expect(text[0]).toContain('Point one')
    expect(text[0]).toContain('Point two')
    expect(text[1]).toContain('Region')
    expect(text[1]).toContain('North')
    expect(text[1]).toContain('42')
  })

  it('keeps slide order from sldIdLst', async () => {
    const out = await pptxToPdf(await pptxFixture())
    const { text } = await extractText(out.bytes)
    expect(text[0]).toContain('Slide Title')
    expect(text[1]).not.toContain('Slide Title')
  })
})

describe('xlsxToPdf', () => {
  it('renders cells, formulas values, dates, merges and bold headers', async () => {
    const out = await xlsxToPdf(await xlsxFixture())
    expect(out.pages).toBeGreaterThanOrEqual(1)
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    expect(all).toContain('Name')
    expect(all).toContain('Apple')
    expect(all).toContain('2023-03-15')
    expect(all).toContain('Merged note')
  })

  it('splits wide sheets across pages', async () => {
    const out = await xlsxToPdf(await xlsxFixture(true))
    expect(out.pages).toBeGreaterThan(2)
  })
})

describe('office helpers and merge', () => {
  it('detects supported extensions', () => {
    expect(officeKind('Report.DOCX')).toBe('docx')
    expect(officeKind('deck.pptx')).toBe('pptx')
    expect(officeKind('book.xlsx')).toBe('xlsx')
    expect(officeKind('photo.png')).toBeNull()
  })

  it('merges converted documents page by page', async () => {
    const a = await docxToPdf(await docxFixture())
    const b = await pptxToPdf(await pptxFixture())
    const merged = await mergePdfs([a.bytes, b.bytes])
    expect(merged.pages).toBe(4)
    const pdf = await PDFDocument.load(merged.bytes)
    expect(pdf.getPageCount()).toBe(4)
  })
})
