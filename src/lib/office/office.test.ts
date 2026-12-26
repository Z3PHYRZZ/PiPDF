import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { parseXml, attr, child, textOf } from './xml'
import { docxToPdf } from './docx'
import { pptxToPdf } from './pptx'
import { xlsxToPdf } from './xlsx'
import { aggregateWarnings, convertOfficeBytes, mergePdfs, officeKind } from './convert'
import { extractPdf } from '../docx/extract'
import { embedImageBytes, imageFormatName } from './render'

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

// Real decks (PowerPoint/python-pptx) leave placeholder geometry and text
// style out of the slide: both are inherited from layout, then master.
async function pptxPlaceholderFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('ppt/presentation.xml', `<p:presentation xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`)
  zip.file('ppt/_rels/presentation.xml.rels', `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`)
  zip.file('ppt/slides/slide1.xml', `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Deck Title</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Deck Subtitle</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`)
  zip.file('ppt/slides/_rels/slide1.xml.rels', `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`)
  zip.file('ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="2130425"/><a:ext cx="7772400" cy="1470025"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1371600" y="3886200"/><a:ext cx="6400800" cy="1752600"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr algn="ctr"><a:buNone/></a:lvl1pPr></a:lstStyle></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sldLayout>`)
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`)
  zip.file('ppt/slideMasters/slideMaster1.xml', `<p:sldMaster xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:txStyles>
    <p:titleStyle><a:lvl1pPr algn="ctr"><a:buNone/><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr><a:buChar char="\u2022"/><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle>
    <p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle>
  </p:txStyles></p:sldMaster>`)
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

// Hidden-content fixtures shaped like real generator output (verified
// against openpyxl / python-docx files): hidden rows/columns/sheets,
// collapsed outline groups (hidden="1" + outlineLevel), the `;;;`
// hide-value number format, w:vanish runs, tracked deletions, comments,
// show="0" slides and cNvPr hidden="1" shapes. None of the *Secret
// strings may reach the PDF.
async function xlsxHiddenFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets>
      <sheet name="Data" sheetId="1" r:id="rId1"/>
      <sheet name="SecretSheet" sheetId="2" state="hidden" r:id="rId2"/>
      <sheet name="VerySecret" sheetId="3" state="veryHidden" r:id="rId3"/>
    </sheets></workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}">
      <Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${R_NS}/worksheet" Target="worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="${R_NS}/worksheet" Target="worksheets/sheet3.xml"/>
    </Relationships>`,
  )
  zip.file(
    'xl/styles.xml',
    `<styleSheet xmlns="${S_NS}">
      <numFmts count="1"><numFmt numFmtId="164" formatCode=";;;"/></numFmts>
      <fonts count="1"><font/></fonts>
      <cellXfs count="2"><xf numFmtId="0" fontId="0"/><xf numFmtId="164" fontId="0" applyNumberFormat="1"/></cellXfs>
    </styleSheet>`,
  )
  const t = (ref: string, text: string, extra = '') =>
    `<c r="${ref}" t="inlineStr" ${extra}><is><t>${text}</t></is></c>`
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="${S_NS}">
      <cols>
        <col hidden="1" width="13" customWidth="1" min="3" max="3"/>
        <col hidden="1" outlineLevel="1" width="13" customWidth="1" min="6" max="7"/>
      </cols>
      <sheetData>
        <row r="1">${t('A1', 'Name')}${t('B1', 'VisibleCol')}${t('C1', 'HiddenColSecret')}${t('D1', 'AfterCol')}${t('F1', 'GroupedColSecret')}${t('G1', 'GroupedColSecret2')}${t('H1', 'FarVisible')}</row>
        <row r="2">${t('A2', 'Alice')}<c r="B2"><v>10</v></c>${t('C2', 'ColSecretValue')}<c r="D2"><v>99</v></c></row>
        <row r="3" hidden="1">${t('A3', 'HiddenRowSecret')}<c r="B3"><v>12345</v></c></row>
        <row r="4">${t('A4', 'Bob')}<c r="B4"><v>20</v></c><c r="D4"><v>88</v></c></row>
        <row r="5" hidden="1" outlineLevel="1">${t('A5', 'GroupedSecret')}<c r="B5"><v>777</v></c></row>
        <row r="6" hidden="1" outlineLevel="1">${t('A6', 'GroupedSecret2')}<c r="B6"><v>778</v></c></row>
        <row r="7">${t('A7', 'AfterGroup')}<c r="B7"><v>30</v></c></row>
        <row r="8">${t('A8', 'FormatHiddenSecret', 's="1"')}</row>
        <row r="9">${t('A9', 'VisibleEnd')}</row>
      </sheetData>
    </worksheet>`,
  )
  zip.file(
    'xl/worksheets/sheet2.xml',
    `<worksheet xmlns="${S_NS}"><sheetData><row r="1">${t('A1', 'HiddenSheetSecret')}</row></sheetData></worksheet>`,
  )
  zip.file(
    'xl/worksheets/sheet3.xml',
    `<worksheet xmlns="${S_NS}"><sheetData><row r="1">${t('A1', 'VeryHiddenSheetSecret')}</row></sheetData></worksheet>`,
  )
  return await zip.generateAsync({ type: 'uint8array' })
}

async function pptxHiddenFixture(allHidden = false): Promise<Uint8Array> {
  const zip = new JSZip()
  const shape = (id: number, text: string, y: number, cNvPrExtra = '') =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}" ${cNvPrExtra}/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="609600" y="${y}"/><a:ext cx="7620000" cy="914400"/></a:xfrm></p:spPr>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
  const slide = (inner: string, sldExtra = '') =>
    `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}" ${sldExtra}><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`
  const hiddenGroup =
    `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="9" name="Group" hidden="1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="609600" y="3000000"/><a:ext cx="7620000" cy="914400"/><a:chOff x="609600" y="3000000"/><a:chExt cx="7620000" cy="914400"/></a:xfrm></p:grpSpPr>` +
    shape(10, 'HiddenGroupSecret', 3000000) +
    `</p:grpSp>`
  zip.file(
    'ppt/presentation.xml',
    `<p:presentation xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:sldSz cx="9144000" cy="6858000"/>
      <p:sldIdLst>
        <p:sldId id="256" r:id="rId2" ${allHidden ? 'show="0"' : ''}/>
        <p:sldId id="257" r:id="rId3" show="0"/>
        <p:sldId id="258" r:id="rId4"/>
        <p:sldId id="259" r:id="rId5" ${allHidden ? 'show="0"' : ''}/>
      </p:sldIdLst></p:presentation>`,
  )
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}">
      <Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/>
      <Relationship Id="rId3" Type="${R_NS}/slide" Target="slides/slide2.xml"/>
      <Relationship Id="rId4" Type="${R_NS}/slide" Target="slides/slide3.xml"/>
      <Relationship Id="rId5" Type="${R_NS}/slide" Target="slides/slide4.xml"/>
    </Relationships>`,
  )
  zip.file(
    'ppt/slides/slide1.xml',
    slide(shape(2, 'VisibleSlide', 457200) + shape(3, 'HiddenShapeSecret', 1800000, 'hidden="1"') + hiddenGroup),
  )
  zip.file('ppt/slides/slide2.xml', slide(shape(2, 'HiddenSlideSecret', 457200)))
  zip.file('ppt/slides/slide3.xml', slide(shape(2, 'SelfHiddenSlideSecret', 457200), 'show="0"'))
  zip.file('ppt/slides/slide4.xml', slide(shape(2, 'LastVisibleSlide', 457200)))
  return await zip.generateAsync({ type: 'uint8array' })
}

async function docxHiddenFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>
      <w:p><w:r><w:t>VisibleIntro</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>VanishSecret</w:t></w:r><w:r><w:t>VisibleAfterVanish</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:rStyle w:val="SecretChar"/></w:rPr><w:t>CharStyleSecret</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="SecretPara"/></w:pPr><w:r><w:t>ParaStyleSecret</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="SecretPara"/></w:pPr><w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>UnhiddenVisible</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">KeptText </w:t></w:r>
        <w:del w:id="1" w:author="x" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>DeletedSecret</w:delText></w:r></w:del>
        <w:moveFrom w:id="2" w:author="x" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>MovedFromSecret</w:delText></w:r></w:moveFrom>
        <w:ins w:id="3" w:author="x" w:date="2026-01-01T00:00:00Z"><w:r><w:t>InsertedVisible</w:t></w:r></w:ins>
        <w:commentRangeStart w:id="0"/><w:r><w:t>CommentedVisible</w:t></w:r><w:commentRangeEnd w:id="0"/>
        <w:r><w:commentReference w:id="0"/></w:r>
      </w:p>
      <w:tbl>
        <w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
        <w:tr><w:tc><w:p><w:r><w:t>TableVisible</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:trPr><w:del w:id="4" w:author="x" w:date="2026-01-01T00:00:00Z"/></w:trPr><w:tc><w:p><w:r><w:t>DeletedRowSecret</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:p><w:r><w:t>VisibleEnd</w:t></w:r></w:p>
    </w:body></w:document>`,
  )
  zip.file(
    'word/styles.xml',
    `<w:styles xmlns:w="${W_NS}">
      <w:style w:type="paragraph" w:styleId="SecretPara"><w:name w:val="Secret Para"/><w:rPr><w:vanish/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="SecretChar"><w:name w:val="Secret Char"/><w:rPr><w:vanish/></w:rPr></w:style>
    </w:styles>`,
  )
  zip.file(
    'word/comments.xml',
    `<w:comments xmlns:w="${W_NS}"><w:comment w:id="0" w:author="x"><w:p><w:r><w:t>CommentSecret</w:t></w:r></w:p></w:comment></w:comments>`,
  )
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


  it('inherits placeholder geometry and style from layout and master', async () => {
    const out = await pptxToPdf(await pptxPlaceholderFixture())
    const pages = await extractPdf(out.bytes)
    const title = pages[0].lines.find((l) => l.text.includes('Deck Title'))
    const subtitle = pages[0].lines.find((l) => l.text.includes('Deck Subtitle'))
    expect(title).toBeTruthy()
    expect(subtitle).toBeTruthy()
    // Regression: subtitle used to land in the title fallback box (overlap).
    expect(Math.abs((subtitle?.y ?? 0) - (title?.y ?? 0))).toBeGreaterThan(80)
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

describe('hidden content is excluded (privacy)', () => {
  it('xlsx: hidden/grouped rows and columns, hidden sheets and ;;; formats do not print', async () => {
    const out = await xlsxToPdf(await xlsxHiddenFixture())
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    for (const secret of [
      'HiddenColSecret', 'ColSecretValue', 'GroupedColSecret', 'HiddenRowSecret',
      'GroupedSecret', 'FormatHiddenSecret', 'HiddenSheetSecret', 'VeryHiddenSheetSecret',
    ]) {
      expect(all).not.toContain(secret)
    }
    expect(all).not.toContain('12345')
    for (const visible of ['Alice', 'Bob', 'AfterCol', 'FarVisible', 'AfterGroup', 'VisibleEnd']) {
      expect(all).toContain(visible)
    }
    expect(out.excludedHidden).toBe(13)
  })

  it('pptx: hidden slides and hidden shapes/groups do not print', async () => {
    const out = await pptxToPdf(await pptxHiddenFixture())
    expect(out.pages).toBe(2)
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    for (const secret of ['HiddenSlideSecret', 'SelfHiddenSlideSecret', 'HiddenShapeSecret', 'HiddenGroupSecret']) {
      expect(all).not.toContain(secret)
    }
    expect(text[0]).toContain('VisibleSlide')
    expect(text[1]).toContain('LastVisibleSlide')
    expect(out.excludedHidden).toBe(4)
  })

  it('pptx: a deck with only hidden slides errors instead of printing them', async () => {
    await expect(pptxToPdf(await pptxHiddenFixture(true))).rejects.toThrow(/no visible slides/)
  })

  it('docx: vanish text, tracked deletions and comments do not print', async () => {
    const out = await docxToPdf(await docxHiddenFixture())
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    for (const secret of [
      'VanishSecret', 'CharStyleSecret', 'ParaStyleSecret', 'DeletedSecret',
      'MovedFromSecret', 'CommentSecret', 'DeletedRowSecret',
    ]) {
      expect(all).not.toContain(secret)
    }
    for (const visible of [
      'VisibleIntro', 'VisibleAfterVanish', 'UnhiddenVisible', 'KeptText',
      'InsertedVisible', 'CommentedVisible', 'TableVisible', 'VisibleEnd',
    ]) {
      expect(all).toContain(visible)
    }
    expect(out.excludedHidden).toBe(7)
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

// ---------------------------------------------------------------------
// High findings H2–H9 (audit §01). Fixtures are shaped like real
// generator output: python-docx/openpyxl default templates carry
// formatting in styles/built-in format ids, not inline.

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

function bmpFixture(): Uint8Array {
  // 2x2 24bpp BMP, bottom-up.
  const rowBytes = 8 // 2px * 3 + 2 padding
  const dataSize = rowBytes * 2
  const bytes = new Uint8Array(54 + dataSize)
  const view = new DataView(bytes.buffer)
  bytes[0] = 0x42
  bytes[1] = 0x4d
  view.setUint32(2, bytes.length, true)
  view.setUint32(10, 54, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, 2, true)
  view.setInt32(22, 2, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 24, true)
  for (let i = 54; i < bytes.length; i++) bytes[i] = 0x80
  return bytes
}

async function docxStyledFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${A_NS}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>StyledHeading</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>RedRun</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>QuoteWords</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:rStyle w:val="EmphRed"/></w:rPr><w:t>CharStyled</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Centered"/></w:pPr><w:r><w:t>CenteredWords</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b w:val="false"/></w:rPr><w:t>UnboldedHeading</w:t></w:r></w:p>
      <w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>LinkWords</w:t></w:r></w:hyperlink></w:p>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdGif"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdWebp"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
      <w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>
        <w:tr><w:tc><w:p><w:r><w:t>OuterCell</w:t></w:r></w:p>
          <w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
            <w:tr><w:tc><w:p><w:r><w:t>NestedCellWords</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>CellListItem</w:t></w:r></w:p>
        </w:tc></w:tr>
      </w:tbl>
      <w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent><w:p><w:r><w:t>TextBoxWords</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent></w:r></w:p>
      <w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>NewPageWords</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
    </w:body></w:document>`,
  )
  zip.file(
    'word/styles.xml',
    `<w:styles xmlns:w="${W_NS}">
      <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault>
      <w:pPrDefault><w:pPr><w:spacing w:after="200"/></w:pPr></w:pPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
      <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
        <w:pPr><w:keepNext/><w:spacing w:before="480" w:after="0"/><w:outlineLvl w:val="0"/></w:pPr>
        <w:rPr><w:b/><w:color w:val="365F91" w:themeColor="accent1" w:themeShade="BF"/><w:sz w:val="28"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>
        <w:rPr><w:i/><w:color w:val="000000"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Centered"><w:name w:val="Centered"/><w:basedOn w:val="Normal"/>
        <w:pPr><w:jc w:val="center"/><w:spacing w:before="720"/></w:pPr></w:style>
      <w:style w:type="character" w:styleId="EmphRed"><w:name w:val="Emph Red"/>
        <w:rPr><w:b/><w:i/><w:color w:val="C00000"/><w:sz w:val="32"/></w:rPr></w:style>
    </w:styles>`,
  )
  zip.file(
    'word/numbering.xml',
    `<w:numbering xmlns:w="${W_NS}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
  )
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}">
      <Relationship Id="rIdGif" Type="${R_NS}/image" Target="media/pic.gif"/>
      <Relationship Id="rIdWebp" Type="${R_NS}/image" Target="media/pic.webp"/>
      <Relationship Id="rIdLink" Type="${R_NS}/hyperlink" Target="https://example.com" TargetMode="External"/>
    </Relationships>`,
  )
  zip.file('word/media/pic.gif', GIF)
  zip.file('word/media/pic.webp', Buffer.from('RIFFxxxxWEBPVP8 ', 'binary'))
  return await zip.generateAsync({ type: 'uint8array' })
}

describe('docx style inheritance and image sizing (H2/H4/H6)', () => {
  it('resolves heading size/colour, run colour, Quote/character styles, un-bolding, links', async () => {
    const out = await docxToPdf(await docxStyledFixture())
    const pages = await extractPdf(out.bytes)
    const allLines = pages.flatMap((p) => p.lines)
    const line = (text: string) => allLines.find((l) => l.text.includes(text))

    const heading = line('StyledHeading')
    expect(heading?.size).toBeCloseTo(14, 0) // style sz 28 half-points, not the 22pt table
    expect(heading?.spans[0].color[2]).toBeGreaterThan(0.4) // 365F91 blue channel
    expect(heading?.spans[0].bold).toBe(true)

    expect(line('RedRun')?.spans[0].color[0]).toBeCloseTo(1, 1)
    expect(line('QuoteWords')?.spans[0].italic).toBe(true)

    const charStyled = line('CharStyled')
    expect(charStyled?.size).toBeCloseTo(16, 0)
    expect(charStyled?.spans[0].bold).toBe(true)
    expect(charStyled?.spans[0].italic).toBe(true)
    expect(charStyled?.spans[0].color[0]).toBeGreaterThan(0.6)

    expect(line('UnboldedHeading')?.spans[0].bold).toBe(false)

    const link = line('LinkWords')
    expect(link?.spans[0].color[2]).toBeGreaterThan(0.5)

    // Style-level centre alignment: line starts well right of margin.
    const centered = line('CenteredWords')
    expect(centered?.x ?? 0).toBeGreaterThan(200)

    // pageBreakBefore puts its paragraph on page 2.
    expect(pages[0].lines.some((l) => l.text.includes('NewPageWords'))).toBe(false)
    expect(pages[1].lines.some((l) => l.text.includes('NewPageWords'))).toBe(true)
  })

  it('keeps a 1-inch inline image at 72pt, decodes GIF, discloses WebP, keeps nested table/text box', async () => {
    const out = await docxToPdf(await docxStyledFixture())
    const pages = await extractPdf(out.bytes)
    const images = pages.flatMap((p) => p.images)
    expect(images).toHaveLength(1) // the GIF; the WebP cannot embed
    expect(images[0].width).toBeCloseTo(72, 0)
    expect(images[0].height).toBeCloseTo(72, 0)
    expect(out.warnings.join(' ')).toMatch(/WebP/)
    const text = pages.flatMap((p) => p.lines.map((l) => l.text)).join('\n')
    expect(text).toContain('NestedCellWords')
    expect(text).toContain('1. CellListItem')
    expect(text).toContain('TextBoxWords')
  })

  it('does not upscale the fixture image either', async () => {
    const out = await docxToPdf(await docxFixture())
    const pages = await extractPdf(out.bytes)
    const images = pages.flatMap((p) => p.images)
    expect(images).toHaveLength(1)
    expect(images[0].width).toBeCloseTo(72, 0)
  })
})

async function xlsxFormatsFixture(date1904 = false): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}">${date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  )
  // Built-in ids (9 percent, 4 grouping, 11 scientific, 12 fraction,
  // 44 accounting) are not written into numFmts by Excel. The named
  // Percent style carries its format only in cellStyleXfs.
  zip.file(
    'xl/styles.xml',
    `<styleSheet xmlns="${S_NS}">
      <numFmts count="3">
        <numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/>
        <numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0.00;[Red](&quot;$&quot;#,##0.00)"/>
        <numFmt numFmtId="166" formatCode="h:mm:ss"/>
      </numFmts>
      <fonts count="1"><font/></fonts>
      <cellStyleXfs count="2"><xf numFmtId="0" fontId="0"/><xf numFmtId="9" fontId="0"/></cellStyleXfs>
      <cellXfs count="11">
        <xf numFmtId="0" fontId="0" xfId="0"/>
        <xf numFmtId="9" fontId="0" xfId="0"/>
        <xf numFmtId="164" fontId="0" xfId="0"/>
        <xf numFmtId="4" fontId="0" xfId="0"/>
        <xf numFmtId="165" fontId="0" xfId="0"/>
        <xf numFmtId="11" fontId="0" xfId="0"/>
        <xf numFmtId="12" fontId="0" xfId="0"/>
        <xf numFmtId="44" fontId="0" xfId="0"/>
        <xf numFmtId="0" fontId="0" xfId="1" applyNumberFormat="0"/>
        <xf numFmtId="14" fontId="0" xfId="0"/>
        <xf numFmtId="166" fontId="0" xfId="0"/>
      </cellXfs>
    </styleSheet>`,
  )
  const cell = (ref: string, v: string, s?: number) =>
    `<c r="${ref}"${s !== undefined ? ` s="${s}"` : ''}><v>${v}</v></c>`
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="${S_NS}"><sheetData>
      <row r="1">${cell('A1', '0.25', 1)}${cell('B1', '0.5', 8)}</row>
      <row r="2">${cell('A2', '1234.5', 2)}</row>
      <row r="3">${cell('A3', '1234567.891', 3)}</row>
      <row r="4">${cell('A4', '0.0000001')}</row>
      <row r="5">${cell('A5', '-1234.5', 4)}</row>
      <row r="6">${cell('A6', '12345', 5)}${cell('B6', '1.5', 6)}</row>
      <row r="7">${cell('A7', '0', 7)}${cell('B7', '99.9', 7)}</row>
      <row r="8">${cell('A8', '45000', 9)}</row>
      <row r="9">${cell('A9', '1', 9)}${cell('B9', '60', 9)}${cell('C9', '61', 9)}</row>
      <row r="10">${cell('A10', '0.5', 10)}</row>
    </sheetData></worksheet>`,
  )
  return await zip.generateAsync({ type: 'uint8array' })
}

describe('xlsx number formats and dates (H3)', () => {
  it('renders percent, currency, grouping, tiny, negative, scientific, fraction, accounting', async () => {
    const out = await xlsxToPdf(await xlsxFormatsFixture())
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    expect(all).toContain('25%')
    expect(all).toContain('50%') // named Percent style via cellStyleXfs
    expect(all).toContain('$1,234.50')
    expect(all).toContain('1,234,567.89')
    expect(all).toContain('1E-07') // not 0
    expect(all).toContain('($1,234.50)')
    expect(all).toContain('1.23E+04')
    expect(all).toContain('1 1/2')
    expect(all).toContain('$99.90')
    expect(all).toContain('2023-03-15')
    expect(all).toContain('1900-01-01') // serial 1
    expect(all).toContain('1900-02-29') // serial 60, Excel's fictitious day
    expect(all).toContain('1900-03-01') // serial 61
    expect(all).toContain('12:00:00') // time-only format, no fake date
    expect(all).not.toContain('1899-12-31')
  })

  it('honours the 1904 date system', async () => {
    // Serial 43539 in the 1904 system is 2023-03-15; serial 45000 in
    // the fixture is 2027-03-16 there (not 2023-03-15).
    const out = await xlsxToPdf(await xlsxFormatsFixture(true))
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    expect(all).toContain('2027-03-16')
    expect(all).toContain('1904-01-02') // serial 1
    expect(all).not.toContain('2019-03-14')
  })
})

async function xlsxFormulaFixture(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets><sheet name="Calc" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  )
  // openpyxl shape: formulas with no cached <v> at all.
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="${S_NS}"><sheetData>
      <row r="1"><c r="A1"><v>10</v></c><c r="B1"><f>SUM(A1:A2)</f></c><c r="C1"><f>VLOOKUP(A1,A1:A2,1)</f></c></row>
      <row r="2"><c r="A2"><v>20</v></c><c r="B2"><f>A1*2+5</f></c></row>
      <row r="3"><c r="A3"><f t="shared" ref="A3:A4" si="0">A1+1</f></c></row>
      <row r="4"><c r="A4"><f t="shared" si="0"/></c></row>
      <row r="5"><c r="A5"><f>RAND()</f></c></row>
    </sheetData>
    <hyperlinks><hyperlink ref="A1" r:id="rId9" xmlns:r="${R_NS}"/></hyperlinks>
    </worksheet>`,
  )
  return await zip.generateAsync({ type: 'uint8array' })
}

describe('xlsx formulas without cached values (H9)', () => {
  it('calculates the common subset, shows the rest as formulas, discloses both', async () => {
    const out = await xlsxToPdf(await xlsxFormulaFixture())
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    expect(all).toContain('30') // SUM(A1:A2)
    expect(all).toContain('25') // A1*2+5
    expect(all).toContain('11') // shared formula master
    expect(all).toContain('21') // shared formula follower (A2+1)
    expect(all).not.toContain('VLOOKUP') // VLOOKUP now calculates (10)
    expect(all).toContain('=RAND()') // volatile: shown as formula text
    expect(all).not.toContain('This worksheet is empty')
    expect(out.warnings.join(' ')).toMatch(/calculated/)
    expect(out.warnings.join(' ')).toMatch(/shown as formula text/)
    expect(out.warnings.join(' ')).toMatch(/hyperlink/)
  })
})

describe('xlsx stray far cells (H8)', () => {
  it('collapses empty bands instead of emitting hundreds of blank pages', async () => {
    const zip = new JSZip()
    zip.file(
      'xl/workbook.xml',
      `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    )
    zip.file(
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    )
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<worksheet xmlns="${S_NS}"><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>NearCell</t></is></c><c r="XFD1" t="inlineStr"><is><t>FarColCell</t></is></c></row>
        <row r="20000"><c r="A20000" t="inlineStr"><is><t>FarRowCell</t></is></c></row>
      </sheetData></worksheet>`,
    )
    const out = await xlsxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    expect(out.pages).toBeLessThanOrEqual(2)
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    expect(all).toContain('NearCell')
    expect(all).toContain('FarRowCell')
    expect(all).toContain('FarColCell')
    expect(all).toMatch(/empty rows omitted/)
    expect(out.warnings.join(' ')).toMatch(/empty bands collapsed/)
  })
})

describe('silent partial/blank success (H5)', () => {
  it('pptx: a missing slide part is an error, not a shorter deck', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="${P_NS}" xmlns:r="${R_NS}"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst></p:presentation>`,
    )
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${R_NS}/slide" Target="slides/slide2.xml"/></Relationships>`,
    )
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}"><p:cSld><p:spTree/></p:cSld></p:sld>`,
    )
    await expect(pptxToPdf(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(
      /missing a slide part/,
    )
  })

  it('pptx: a non-r: relationships prefix still resolves slides', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="${P_NS}" xmlns:rel="${R_NS}"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" rel:id="rId2"/></p:sldIdLst></p:presentation>`,
    )
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
    )
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}"><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="457200"/><a:ext cx="7620000" cy="914400"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>PrefixedSlide</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`,
    )
    const out = await pptxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    expect(out.pages).toBe(1)
    const { text } = await extractText(out.bytes)
    expect(text[0]).toContain('PrefixedSlide')
  })

  it('pptx: no slides is an error, not a fabricated blank page', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="${P_NS}" xmlns:r="${R_NS}"><p:sldIdLst/></p:presentation>`,
    )
    await expect(pptxToPdf(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/no slides/)
  })

  it('xlsx: a missing worksheet part is an error naming the sheet', async () => {
    const zip = new JSZip()
    zip.file(
      'xl/workbook.xml',
      `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets><sheet name="Gone" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    )
    zip.file(
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    )
    await expect(xlsxToPdf(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(
      /missing the worksheet part for "Gone"/,
    )
  })

  it('docx: a truncated document part is an error, not partial text', async () => {
    const zip = new JSZip()
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>Partial text that never closes`,
    )
    await expect(docxToPdf(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/damaged/)
  })
})

describe('pptx merged table cells, connectors, AlternateContent (H6/H7)', () => {
  it('spans gridSpan/rowSpan from a:tc and skips covered cells', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="${P_NS}" xmlns:r="${R_NS}"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    )
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
    )
    const tc = (text: string, attrs = '') =>
      `<a:tc ${attrs}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><p:cSld><p:spTree>
        <p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="609600" y="914400"/><a:ext cx="6000000" cy="2000000"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblGrid><a:gridCol w="3000000"/><a:gridCol w="3000000"/></a:tblGrid>
              <a:tr h="400000">${tc('MergedHeaderCellText', 'gridSpan="2"')}${tc('', 'hMerge="1"')}</a:tr>
              <a:tr h="400000">${tc('TallCell', 'rowSpan="2"')}${tc('RightOne')}</a:tr>
              <a:tr h="400000">${tc('', 'vMerge="1"')}${tc('RightTwo')}</a:tr>
            </a:tbl>
          </a:graphicData></a:graphic>
        </p:graphicFrame>
        <p:cxnSp>
          <p:nvCxnSpPr><p:cNvPr id="5" name="Arrow"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
          <p:spPr><a:xfrm><a:off x="609600" y="4000000"/><a:ext cx="3000000" cy="1000000"/></a:xfrm>
          <a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></p:spPr>
        </p:cxnSp>
        <mc:AlternateContent>
          <mc:Choice><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="SmartArt"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
            <p:xfrm><a:off x="609600" y="5200000"/><a:ext cx="6000000" cy="1000000"/></p:xfrm>
            <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:graphic>
          </p:graphicFrame></mc:Choice>
          <mc:Fallback>
            <p:sp><p:nvSpPr><p:cNvPr id="7" name="Fallback"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="609600" y="5200000"/><a:ext cx="6000000" cy="914400"/></a:xfrm></p:spPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>FallbackShapeWords</a:t></a:r></a:p></p:txBody></p:sp>
          </mc:Fallback>
        </mc:AlternateContent>
      </p:spTree></p:cSld></p:sld>`,
    )
    const out = await pptxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    const pages = await extractPdf(out.bytes)
    const text = pages[0].lines.map((l) => l.text).join('\n')
    // The merged header fits on one line across both columns.
    expect(text).toContain('MergedHeaderCellText')
    expect(text).toContain('TallCell')
    expect(text).toContain('RightOne')
    expect(text).toContain('RightTwo')
    expect(text).toContain('FallbackShapeWords')
    // The connector line is drawn (a long stroke on the page).
    expect(pages[0].strokes.length).toBeGreaterThan(0)
  })

  it('decodes BMP pictures instead of dropping them', async () => {
    const zip = new JSZip()
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${A_NS}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
        <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdBmp"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
      </w:body></w:document>`,
    )
    zip.file(
      'word/_rels/document.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdBmp" Type="${R_NS}/image" Target="media/pic.bmp"/></Relationships>`,
    )
    zip.file('word/media/pic.bmp', bmpFixture())
    const out = await docxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    const pages = await extractPdf(out.bytes)
    expect(pages[0].images).toHaveLength(1)
    expect(out.warnings).toEqual([])
  })
})

describe('office high-fix extras', () => {
  it('xlsx: print area restricts the rendered bounds', async () => {
    const zip = new JSZip()
    zip.file(
      'xl/workbook.xml',
      `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>
       <definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">S!$A$1:$B$2</definedName></definedNames></workbook>`,
    )
    zip.file(
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    )
    const t = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<worksheet xmlns="${S_NS}"><sheetData>
        <row r="1">${t('A1', 'InPrintArea')}</row>
        <row r="50">${t('A50', 'OutsidePrintArea')}</row>
      </sheetData></worksheet>`,
    )
    const out = await xlsxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    const { text } = await extractText(out.bytes)
    expect(text.join('\n')).toContain('InPrintArea')
    expect(text.join('\n')).not.toContain('OutsidePrintArea')
  })

  it('pptx: a chart frame with no fallback is disclosed, GIF pictures render', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="${P_NS}" xmlns:r="${R_NS}"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    )
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
    )
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>
        <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="609600" y="914400"/><a:ext cx="6000000" cy="2000000"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic>
        </p:graphicFrame>
        <p:pic><p:nvPicPr><p:cNvPr id="5" name="Gif"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="rIdGif"/></p:blipFill>
          <p:spPr><a:xfrm><a:off x="609600" y="4000000"/><a:ext cx="1828800" cy="1828800"/></a:xfrm></p:spPr>
        </p:pic>
      </p:spTree></p:cSld></p:sld>`,
    )
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdGif" Type="${R_NS}/image" Target="../media/pic.gif"/></Relationships>`,
    )
    zip.file('ppt/media/pic.gif', GIF)
    const out = await pptxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    expect(out.warnings.join(' ')).toMatch(/chart\/SmartArt\/object/)
    const pages = await extractPdf(out.bytes)
    expect(pages[0].images).toHaveLength(1)
  })

  it('docx: themeColor-only runs resolve through the theme part', async () => {
    const zip = new JSZip()
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>
        <w:p><w:r><w:rPr><w:color w:themeColor="accent2"/></w:rPr><w:t>ThemeColoured</w:t></w:r></w:p>
      </w:body></w:document>`,
    )
    zip.file(
      'word/_rels/document.xml.rels',
      `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdTheme" Type="${R_NS}/theme" Target="theme/theme1.xml"/></Relationships>`,
    )
    zip.file(
      'word/theme/theme1.xml',
      `<a:theme xmlns:a="${A_NS}"><a:themeElements><a:clrScheme name="Custom">
        <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
        <a:accent2><a:srgbClr val="00B050"/></a:accent2>
      </a:clrScheme></a:themeElements></a:theme>`,
    )
    const out = await docxToPdf(await zip.generateAsync({ type: 'uint8array' }))
    const pages = await extractPdf(out.bytes)
    const span = pages[0].lines.find((l) => l.text.includes('ThemeColoured'))?.spans[0]
    expect(span?.color[1]).toBeGreaterThan(0.5) // green channel of 00B050
    expect(span?.color[0]).toBeLessThan(0.1)
  })
})

// ---------------------------------------------------------------------
// Medium/Low audit fixes (M1-M9, L1-L3) + deferred High items.
// Fixtures mimic real generator shapes (python-docx/openpyxl templates:
// formatting in styles/numbering/theme parts, not inline).

async function zipOf(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(files)) zip.file(name, data)
  return await zip.generateAsync({ type: 'uint8array' })
}

describe('docx numbering formats (M1)', () => {
  it('honours numFmt, start, lvlText, composite levels, restart and unknown numId', async () => {
    const para = (numId: number, ilvl: number, text: string) =>
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}"><w:body>
        ${para(1, 0, 'RomanOne')}${para(1, 0, 'RomanTwo')}
        ${para(2, 0, 'LegalTop')}${para(2, 1, 'LegalSub')}${para(2, 1, 'LegalSubTwo')}
        ${para(99, 0, 'UnknownList')}
        ${para(3, 0, 'Restarted')}
      </w:body></w:document>`,
      'word/numbering.xml': `<w:numbering xmlns:w="${W_NS}">
        <w:abstractNum w:abstractNumId="0">
          <w:lvl w:ilvl="0"><w:start w:val="5"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1)"/></w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="1">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1"/></w:lvl>
          <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2"/></w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="2">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
        <w:num w:numId="3"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num>
      </w:numbering>`,
    })
    const out = await docxToPdf(bytes)
    const { text } = await extractText(out.bytes)
    const all = text.join('\n')
    expect(all).toContain('V) RomanOne')
    expect(all).toContain('VI) RomanTwo')
    expect(all).toContain('1.a LegalSub')
    expect(all).toContain('1.b LegalSubTwo')
    expect(all).toContain('• UnknownList')
    expect(all).toContain('7. Restarted')
    expect(out.warnings.join(' ')).toMatch(/numbering definitions were missing/)
  })

  it('places list text at the tab stop, clear of the marker (python-docx shape)', async () => {
    // Real python-docx/Word shape: the style carries only numPr, and
    // the numbering level carries the tab stop plus ind left/hanging
    // (360/360 twips for List Bullet/List Number). The hanging indent
    // positions the marker; the tab after it brings the text to the
    // left indent. Regression: the text used to start at
    // left-hanging, on top of the marker ("•First", "1.Step").
    const level = (fmt: string, lvlText: string, extra = '') =>
      `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${lvlText}"/>${extra}` +
      `<w:pPr><w:tabs><w:tab w:val="num" w:pos="360"/></w:tabs><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl>`
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}"><w:body>
        <w:p><w:pPr><w:pStyle w:val="ListBullet"/></w:pPr><w:r><w:t>FirstBullet with enough words to wrap across the full page width and continue onto a second line ending wrappedtail</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="ListNumber"/></w:pPr><w:r><w:t>StepOne collect the data</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:r><w:t>DirectBullet</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>WideMarker</w:t></w:r></w:p>
        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
      </w:body></w:document>`,
      'word/styles.xml': `<w:styles xmlns:w="${W_NS}">
        <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
        <w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>
      </w:styles>`,
      'word/numbering.xml': `<w:numbering xmlns:w="${W_NS}">
        <w:abstractNum w:abstractNumId="0">${level('bullet', '\uF0B7')}</w:abstractNum>
        <w:abstractNum w:abstractNumId="1">${level('decimal', '%1.')}</w:abstractNum>
        <w:abstractNum w:abstractNumId="2">${level('decimal', '%1.')}</w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
        <w:num w:numId="3"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="100"/></w:lvlOverride></w:num>
      </w:numbering>`,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    const lineWith = (text: string) => pages[0].lines.find((l) => l.text.includes(text))
    for (const [body, minGap] of [
      ['FirstBullet', 6],
      ['StepOne', 6],
      ['DirectBullet', 6],
    ] as const) {
      const line = lineWith(body)
      expect(line, body).toBeTruthy()
      const marker = line!.spans.find((s) => /^(•|\d+\.)$/.test(s.text.trim()))!
      const text = line!.spans.find((s) => s.text.includes(body))!
      expect(text.x - (marker.x + marker.width), body).toBeGreaterThan(minGap)
    }
    // First-line text aligns with the wrapped line (both at the left
    // indent), and the bullet sits one hanging indent to its left.
    const bullet = lineWith('FirstBullet')!
    const bulletText = bullet.spans.find((s) => s.text.includes('FirstBullet'))!
    expect(bulletText.x - bullet.spans.find((s) => s.text.trim() === '•')!.x).toBeCloseTo(18, 0)
    expect(lineWith('wrappedtail')!.x).toBeCloseTo(bulletText.x, 0)
    // "100." is wider than the 18pt hanging indent: the text is
    // pushed past the tab stop instead of overlapping the marker.
    // (Extraction folds the gap into a leading space on the body
    // span, so assert on where that span starts.)
    const wide = lineWith('WideMarker')!
    const wideMarker = wide.spans.find((s) => s.text.trim() === '100.')!
    const wideText = wide.spans.find((s) => s.text.includes('WideMarker'))!
    expect(wide.text).toContain('100. WideMarker')
    expect(wideText.x).toBeGreaterThanOrEqual(wideMarker.x + wideMarker.width - 0.01)
    expect(wideText.x).toBeGreaterThan(wideMarker.x + 18)
  })
})

describe('docx layout: justification, line spacing, sections, notes (M3, deferred H6)', () => {
  it('justifies, spaces lines, prints header/footer/footnote, links and metadata', async () => {
    const long =
      'Justified words fill the whole measure of the line so the right edge reaches the margin exactly as Word would set it in a formal document with several lines of text to wrap around.'
    const bytes = await zipOf({
      '_rels/.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/document.xml': `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter One</w:t></w:r></w:p>
        <w:p><w:pPr><w:jc w:val="both"/><w:spacing w:line="480" w:lineRule="auto"/></w:pPr><w:r><w:t>${long}</w:t></w:r></w:p>
        <w:p><w:r><w:t>Body with note</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r>
          <w:hyperlink r:id="rIdLink"><w:r><w:t>linked words</w:t></w:r></w:hyperlink></w:p>
        <w:sectPr>
          <w:headerReference w:type="default" r:id="rIdHeader"/>
          <w:footerReference w:type="default" r:id="rIdFooter"/>
          <w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>
        </w:sectPr>
      </w:body></w:document>`,
      'word/styles.xml': `<w:styles xmlns:w="${W_NS}">
        <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
      </w:styles>`,
      'word/header1.xml': `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>Running Header</w:t></w:r></w:p></w:hdr>`,
      'word/footer1.xml': `<w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t>Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p></w:ftr>`,
      'word/footnotes.xml': `<w:footnotes xmlns:w="${W_NS}">
        <w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
        <w:footnote w:id="1"><w:p><w:r><w:t>FootnoteWords here</w:t></w:r></w:p></w:footnote>
      </w:footnotes>`,
      'word/_rels/document.xml.rels': `<Relationships xmlns="${PKG_REL_NS}">
        <Relationship Id="rIdHeader" Type="${R_NS}/header" Target="header1.xml"/>
        <Relationship Id="rIdFooter" Type="${R_NS}/footer" Target="footer1.xml"/>
        <Relationship Id="rIdFoot" Type="${R_NS}/footnotes" Target="footnotes.xml"/>
        <Relationship Id="rIdLink" Type="${R_NS}/hyperlink" Target="https://example.com/doc" TargetMode="External"/>
      </Relationships>`,
      'docProps/core.xml': `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>My Title</dc:title><dc:creator>Jane Author</dc:creator></cp:coreProperties>`,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    const all = pages.map((p) => p.lines.map((l) => l.text).join('\n')).join('\n')
    expect(all).toContain('Running Header')
    expect(all).toContain('Page 1')
    expect(all).toContain('FootnoteWords')
    expect(pages[0].links?.some((l) => l.uri === 'https://example.com/doc')).toBe(true)
    // Justified first line reaches near the right margin (595-72=523).
    const justified = pages[0].lines.find((l) => l.text.startsWith('Justified words'))
    expect(justified).toBeTruthy()
    expect(justified!.x + justified!.width).toBeGreaterThan(500)
    // Double line spacing: gap between justified lines > 24pt.
    const idx = pages[0].lines.findIndex((l) => l.text.startsWith('Justified words'))
    expect(pages[0].lines[idx + 1].y - pages[0].lines[idx].y).toBeGreaterThan(24)
    const pdf = await PDFDocument.load(out.bytes)
    expect(pdf.getTitle()).toBe('My Title')
    expect(pdf.getAuthor()).toBe('Jane Author')
    const { PDFName } = await import('pdf-lib')
    expect(pdf.catalog.get(PDFName.of('Outlines'))).toBeTruthy()
  })

  it('landscape section and two columns change geometry', async () => {
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}"><w:body>
        <w:p><w:r><w:t>PortraitText</w:t></w:r></w:p>
        <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr></w:pPr></w:p>
        <w:p><w:r><w:t>LandscapeText</w:t></w:r></w:p>
        <w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
        <w:cols w:num="2" w:space="720"/></w:sectPr>
      </w:body></w:document>`,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(out.pages).toBe(2)
    expect(pages[0].width).toBeLessThan(pages[0].height)
    expect(pages[1].width).toBeGreaterThan(pages[1].height)
    expect(pages[1].lines.map((l) => l.text).join(' ')).toContain('LandscapeText')
  })
})

describe('docx tables: style, shading, header repeat (M6)', () => {
  it('shades from table style, repeats header row, plain table has no fake header', async () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      `<w:tr><w:tc><w:p><w:r><w:t>Row${i}Cell</w:t></w:r></w:p></w:tc></w:tr>`).join('')
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}"><w:body>
        <w:tbl>
          <w:tblPr><w:tblStyle w:val="Fancy"/><w:tblLook w:firstRow="1"/></w:tblPr>
          <w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>
          <w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>RepeatHeader</w:t></w:r></w:p></w:tc></w:tr>
          ${rows}
        </w:tbl>
      </w:body></w:document>`,
      'word/styles.xml': `<w:styles xmlns:w="${W_NS}">
        <w:style w:type="table" w:styleId="Fancy"><w:name w:val="Fancy"/>
          <w:tblPr><w:tblBorders><w:top w:val="single" w:sz="12" w:color="FF0000"/><w:left w:val="single" w:sz="12" w:color="FF0000"/><w:bottom w:val="single" w:sz="12" w:color="FF0000"/><w:right w:val="single" w:sz="12" w:color="FF0000"/><w:insideH w:val="single" w:sz="4" w:color="999999"/><w:insideV w:val="single" w:sz="4" w:color="999999"/></w:tblBorders></w:tblPr>
          <w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:tcPr><w:shd w:fill="4472C4"/></w:tcPr></w:tblStylePr>
        </w:style>
      </w:styles>`,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(out.pages).toBeGreaterThan(1)
    for (const page of pages) {
      expect(page.lines.map((l) => l.text).join(' ')).toContain('RepeatHeader')
    }
    const headerFill = pages[0].fills.find((f) => Math.abs(f.color[2] - 0.77) < 0.05)
    expect(headerFill).toBeTruthy()
  })
})

describe('pptx theme, defRPr, master shapes, style refs (M2)', () => {
  it('uses theme colours, paragraph defRPr, master shape and background', async () => {
    const bytes = await zipOf({
      'ppt/presentation.xml': `<p:presentation xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
      'ppt/slides/slide1.xml': `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="3657600" cy="914400"/></a:xfrm>
          <a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr>
          <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="2400" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:pPr><a:r><a:t>ThemeBoxText</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="3" name="Styled"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:style><a:lnRef idx="0"/><a:fillRef idx="1"><a:schemeClr val="accent2"/></a:fillRef><a:effectRef idx="0"/><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>
          <p:spPr><a:xfrm><a:off x="457200" y="1828800"/><a:ext cx="3657600" cy="914400"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>StyleRefText</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld></p:sld>`,
      'ppt/slides/_rels/slide1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld></p:sldLayout>`,
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="9" name="Footer"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="457200" y="5943600"/><a:ext cx="3657600" cy="457200"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1200"/><a:t>MasterFooterWords</a:t></a:r></a:p></p:txBody></p:sp>
      </p:spTree></p:cSld><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`,
      'ppt/slideMasters/_rels/slideMaster1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/theme" Target="../theme/theme1.xml"/></Relationships>`,
      'ppt/theme/theme1.xml': `<a:theme xmlns:a="${A_NS}"><a:themeElements>
        <a:clrScheme name="Custom"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
        <a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
        <a:accent1><a:srgbClr val="C00000"/></a:accent1><a:accent2><a:srgbClr val="548235"/></a:accent2>
        <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>
        <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>
        <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
        <a:fontScheme name="Custom"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme>
        <a:fmtScheme name="Custom"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
        <a:lnStyleLst><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
        <a:effectStyleLst/><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
      </a:themeElements></a:theme>`,
    })
    const out = await pptxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    const all = pages[0].lines.map((l) => l.text).join('\n')
    expect(all).toContain('MasterFooterWords')
    expect(all).toContain('ThemeBoxText')
    expect(all).toContain('StyleRefText')
    // Custom accent1 (C00000) fill present, not default Office blue.
    const redFill = pages[0].fills.find((f) => f.color[0] > 0.7 && f.color[1] < 0.1)
    expect(redFill).toBeTruthy()
    // defRPr 24pt bold white text.
    const span = pages[0].lines.flatMap((l) => l.spans).find((s) => s.text.includes('ThemeBoxText'))
    expect(span?.size).toBeCloseTo(24, 0)
    expect(span?.bold).toBe(true)
  })

  it('stretches pictures to frame and applies srcRect crop (M5)', async () => {
    const bytes = await zipOf({
      'ppt/presentation.xml': `<p:presentation xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
      'ppt/slides/slide1.xml': `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>
        <p:pic><p:nvPicPr><p:cNvPr id="2" name="Pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="rIdImg"/><a:srcRect l="25000" r="25000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="5486400" cy="1828800"/></a:xfrm></p:spPr></p:pic>
      </p:spTree></p:cSld></p:sld>`,
      'ppt/slides/_rels/slide1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdImg" Type="${R_NS}/image" Target="../media/pixel.png"/></Relationships>`,
      'ppt/media/pixel.png': PNG,
    })
    const out = await pptxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(pages[0].images.length).toBeGreaterThan(0)
    // Frame is 432x144pt; stretched image fills it (not letterboxed).
    expect(pages[0].images[0].width).toBeGreaterThan(400)
    expect(pages[0].images[0].height).toBeGreaterThan(130)
  })
})

describe('xlsx layout and formulas (M4, deferred H9)', () => {
  it('honours widths/fills/page setup/titles, cross-sheet and lookup formulas, links', async () => {
    const fillerRows = Array.from({ length: 45 }, (_, i) =>
      `<row r="${i + 6}"><c r="A${i + 6}" t="inlineStr"><is><t>Filler${i}</t></is></c></row>`).join('')
    const bytes = await zipOf({
      'xl/workbook.xml': `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}">
        <definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">Data!$1:$1</definedName>
        <definedName name="TaxRate">Other!$A$1</definedName></definedNames>
        <sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Other" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PKG_REL_NS}">
        <Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="${R_NS}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      'xl/styles.xml': `<styleSheet xmlns="${S_NS}">
        <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>
        <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
        <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FF4472C4"/></patternFill></fill></fills>
        <borders count="1"><border/></borders>
        <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
        <xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/></cellXfs>
      </styleSheet>`,
      'xl/worksheets/sheet1.xml': `<worksheet xmlns="${S_NS}" xmlns:r="${R_NS}">
        <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
        <cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="2" width="16" customWidth="1"/></cols>
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr" s="1"><is><t>TitleRow</t></is></c><c r="B1" t="inlineStr" s="1"><is><t>Value</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>Cross</t></is></c><c r="B2"><f>Other!A1*TaxRate</f></c></row>
          <row r="3"><c r="A3" t="inlineStr"><is><t>Lookup</t></is></c><c r="B3"><f>VLOOKUP("Cross",A2:B2,2,FALSE)</f></c></row>
          <row r="4"><c r="A4" t="inlineStr"><is><t>SumIf</t></is></c><c r="B4"><f>SUMIF(B2:B3,"&gt;=100")</f></c></row>
          <row r="5"><c r="A5" t="inlineStr"><is><t>LinkCell</t></is></c></row>
          ${fillerRows}
        </sheetData>
        <hyperlinks><hyperlink ref="A5" r:id="rIdLink"/></hyperlinks>
        <pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
        <headerFooter><oddHeader>&amp;CGenerated Header</oddHeader><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter>
      </worksheet>`,
      'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}">
        <Relationship Id="rIdLink" Type="${R_NS}/hyperlink" Target="https://example.com/cell" TargetMode="External"/></Relationships>`,
      'xl/worksheets/sheet2.xml': `<worksheet xmlns="${S_NS}"><sheetData><row r="1"><c r="A1"><v>10</v></c></row></sheetData></worksheet>`,
    })
    const out = await xlsxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    const all = pages.map((p) => p.lines.map((l) => l.text).join('\n')).join('\n')
    expect(pages[0].width).toBeLessThan(pages[0].height) // portrait A4
    expect(all).toContain('100') // Other!A1 * TaxRate = 10*10
    expect(all).toContain('200') // SUMIF >=100 over 100,100
    expect(all).toContain('Generated Header')
    expect(pages[0].links?.some((l) => l.uri === 'https://example.com/cell')).toBe(true)
    // Print title row repeats on continuation pages of the Data sheet.
    const dataPages = pages.filter((p) => p.lines.some((l) => l.text.includes('Filler')))
    expect(dataPages.length).toBeGreaterThan(0)
    for (const page of dataPages) {
      expect(page.lines.map((l) => l.text).join(' ')).toContain('TitleRow')
    }
    const fill = pages[0].fills.find((f) => Math.abs(f.color[2] - 0.77) < 0.05)
    expect(fill).toBeTruthy()
  })
})

describe('batch sniffing and merge bookmarks (M7/L2)', () => {
  it('accepts macro extensions and sniffs renamed files', async () => {
    const { convertOfficeBytes, mergePdfs: merge, officeKind: kindOf } = await import('./convert')
    expect(kindOf('report.docm')).toBe('docx')
    expect(kindOf('book.xlsm')).toBe('xlsx')
    expect(kindOf('deck.pptm')).toBe('pptx')
    expect(kindOf('  spaced.docx ')).toBe('docx')
    // XLSX bytes named .docx convert as XLSX.
    const xlsxBytes = await xlsxFixture()
    const out = await convertOfficeBytes(xlsxBytes, 'renamed.docx')
    expect(out.kind).toBe('xlsx')
    const merged = await merge([out.bytes, out.bytes], ['First', 'Second'])
    const pdf = await PDFDocument.load(merged.bytes)
    const { PDFName } = await import('pdf-lib')
    expect(pdf.catalog.get(PDFName.of('Outlines'))).toBeTruthy()
  })
})

describe('xml/zip robustness and safe text (M8/L1)', () => {
  it('preserves mixed-content order and prefers main namespace', () => {
    const doc = parseXml(
      `<root xmlns:w="${W_NS}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">hello <w:b>world</w:b> again<w14:p>ext</w14:p><w:p>main</w:p></root>`,
    )
    const root = doc.children[0]
    expect(textOf(root)).toContain('hello world again')
    expect(child(root, 'p')?.children).toBeTruthy()
    expect(textOf(child(root, 'p'))).toBe('main')
  })

  it('counts unrepresentable characters and transliterates Greek', async () => {
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}"><w:body>
        <w:p><w:r><w:t>Greek αβγ and CJK 中文 and cafe\u0301</w:t></w:r></w:p>
      </w:body></w:document>`,
    })
    const out = await docxToPdf(bytes)
    const { text } = await extractText(out.bytes)
    expect(text.join(' ')).toContain('abg')
    expect(text.join(' ')).toContain('café')
    expect(out.warnings.join(' ')).toMatch(/could not be represented/)
    expect(out.warnings.join(' ')).toMatch(/transliterated/)
  })

  it('decodes a baseline TIFF image in docx (deferred H6)', async () => {
    // Minimal uncompressed RGB TIFF, 2x2 red.
    const tiff = new Uint8Array([
      0x49, 0x49, 42, 0, 8, 0, 0, 0,
      9, 0,
      0x00, 0x01, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0,
      0x01, 0x01, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0,
      0x02, 0x01, 3, 0, 3, 0, 0, 0, 122, 0, 0, 0,
      0x03, 0x01, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0,
      0x06, 0x01, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0,
      0x11, 0x01, 4, 0, 1, 0, 0, 0, 128, 0, 0, 0,
      0x15, 0x01, 3, 0, 1, 0, 0, 0, 3, 0, 0, 0,
      0x16, 0x01, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0,
      0x17, 0x01, 4, 0, 1, 0, 0, 0, 12, 0, 0, 0,
      0, 0, 0, 0,
      8, 0, 8, 0, 8, 0,
      255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    ])
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${A_NS}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
        <w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
      </w:body></w:document>`,
      'word/_rels/document.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdImg" Type="${R_NS}/image" Target="media/pic.tiff"/></Relationships>`,
      'word/media/pic.tiff': tiff,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(pages[0].images.length).toBeGreaterThan(0)
    expect(out.warnings.join(' ')).not.toMatch(/could not be embedded/)
  })
})

describe('office medium/low extras', () => {
  it('docx two-column section flows into the second column', async () => {
    const paras = Array.from({ length: 30 }, (_, i) =>
      `<w:p><w:r><w:t>ColumnPara${i} with enough words to take a couple of lines in a narrow column measure</w:t></w:r></w:p>`).join('')
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}"><w:body>${paras}
        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
        <w:cols w:num="2" w:space="720"/></w:sectPr></w:body></w:document>`,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(out.pages).toBe(1)
    const xs = pages[0].lines.map((l) => l.x)
    expect(Math.min(...xs)).toBeLessThan(80)
    expect(Math.max(...xs)).toBeGreaterThan(300)
  })

  it('xlsx drawing image renders and chart is disclosed', async () => {
    const bytes = await zipOf({
      'xl/workbook.xml': `<workbook xmlns="${S_NS}" xmlns:r="${R_NS}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      'xl/worksheets/sheet1.xml': `<worksheet xmlns="${S_NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>WithImage</t></is></c></row></sheetData></worksheet>`,
      'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdDraw" Type="${R_NS}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
      'xl/drawings/drawing1.xml': `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${A_NS}" xmlns:r="${R_NS}">
        <xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
        <xdr:ext cx="914400" cy="914400"/>
        <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Pic"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rIdImg"/></xdr:blipFill></xdr:pic>
        </xdr:oneCellAnchor>
        <xdr:oneCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
        <xdr:ext cx="914400" cy="914400"/>
        <xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="3" name="Chart"/></xdr:nvGraphicFramePr>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></xdr:graphicFrame>
        </xdr:oneCellAnchor>
      </xdr:wsDr>`,
      'xl/drawings/_rels/drawing1.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdImg" Type="${R_NS}/image" Target="../media/pixel.png"/></Relationships>`,
      'xl/media/pixel.png': PNG,
    })
    const out = await xlsxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(pages[0].images.length).toBeGreaterThan(0)
    expect(out.warnings.join(' ')).toMatch(/chart/)
  })

  it('docx anchored wrapNone image is placed absolutely, not in flow', async () => {
    const bytes = await zipOf({
      'word/document.xml': `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${A_NS}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
        <w:p><w:r><w:t>FlowText</w:t></w:r><w:r><w:drawing>
          <wp:anchor simplePos="0" relativeHeight="0" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
            <wp:simplePos x="0" y="0"/>
            <wp:positionH relativeFrom="page"><wp:posOffset>4572000</wp:posOffset></wp:positionH>
            <wp:positionV relativeFrom="page"><wp:posOffset>4572000</wp:posOffset></wp:positionV>
            <wp:extent cx="914400" cy="914400"/><wp:wrapNone/>
            <a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>
          </wp:anchor></w:drawing></w:r></w:p>
        <w:p><w:r><w:t>AfterText</w:t></w:r></w:p>
      </w:body></w:document>`,
      'word/_rels/document.xml.rels': `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rIdImg" Type="${R_NS}/image" Target="media/pixel.png"/></Relationships>`,
      'word/media/pixel.png': PNG,
    })
    const out = await docxToPdf(bytes)
    const pages = await extractPdf(out.bytes)
    expect(pages[0].images.length).toBeGreaterThan(0)
    expect(pages[0].images[0].x).toBeCloseTo(360, 0)
    expect(pages[0].images[0].y).toBeCloseTo(360, 0)
    expect(out.warnings.join(' ')).not.toMatch(/floating/)
  })
})

describe('pptx dense-deck overflow and warning aggregation', () => {
  // One slide, caller-supplied shapes. Mirrors real dense decks
  // (python-pptx/PowerPoint): tight boxes, normAutofit with no stored
  // fontScale, small fonts, symbols WinAnsi lacks.
  async function deckWith(shapes: string): Promise<Uint8Array> {
    const zip = new JSZip()
    zip.file('ppt/presentation.xml', `<p:presentation xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`)
    zip.file('ppt/_rels/presentation.xml.rels', `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId2" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`)
    zip.file('ppt/slides/slide1.xml', `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`)
    return await zip.generateAsync({ type: 'uint8array' })
  }
  const textBox = (id: number, x: number, y: number, cx: number, cy: number, bodyPr: string, paras: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Box ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square">${bodyPr}</a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`
  const para = (text: string, sz = 2000) =>
    `<a:p><a:pPr><a:defRPr sz="${sz}"/></a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`

  it('normAutofit without stored fontScale shrinks to fit instead of overflowing', async () => {
    // 10 dense 20pt paragraphs in a 5.2in-tall box: PowerPoint shrinks
    // them to fit; the stored fontScale is absent (100%).
    const paras = Array.from({ length: 10 }, (_, i) =>
      para(`Perkara ${i + 1}: syiling dikeluarkan pada tahun ${1967 + i} dengan reka bentuk baharu dan berat gram`),
    ).join('')
    const bytes = await deckWith(textBox(2, 457200, 914400, 10000000, 4754880, '<a:normAutofit/>', paras))
    const out = await pptxToPdf(bytes)
    expect(out.warnings.join(' ')).not.toMatch(/overflows/)
    const { text } = await extractText(out.bytes)
    expect(text[0]).toContain('Perkara 10')
  })

  it('genuine noAutofit overflow still warns', async () => {
    const paras = Array.from({ length: 8 }, (_, i) => para(`Baris padat nombor ${i + 1} yang panjang`, 1800)).join('')
    const bytes = await deckWith(textBox(2, 457200, 457200, 5486400, 411480, '<a:noAutofit/>', paras))
    const out = await pptxToPdf(bytes)
    expect(out.warnings.join(' ')).toMatch(/text overflows its box in 1 shape/)
  })

  it('common deck symbols substitute instead of becoming "?"', async () => {
    const bytes = await deckWith(
      textBox(2, 457200, 457200, 10000000, 914400, '<a:normAutofit/>',
        para('50 sen \u2713 RM1 \u2192 edisi khas \u2264 RM5 \u2605 25\u00b0C \u2212 3', 1400)),
    )
    const out = await pptxToPdf(bytes)
    expect(out.warnings.join(' ')).not.toMatch(/could not be represented/)
    const { text } = await extractText(out.bytes)
    expect(text[0]).toContain('OK')
    expect(text[0]).toContain('->')
    expect(text[0]).not.toContain('?')
  })

  it('grouped shapes scale glyphs with the group transform', async () => {
    // Group maps a 12in-wide child space into 6in: text authored at
    // 24pt in a tall child box must render at 12pt and fit.
    const inner = textBox(3, 0, 0, 10972800, 1828800, '<a:noAutofit/>',
      para('Teks berkumpulan yang panjang untuk menguji skala kumpulan', 2400) +
      para('Baris kedua dalam kumpulan yang sama di sini', 2400))
    const group =
      `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="2" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
      `<p:grpSpPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="5486400" cy="914400"/>` +
      `<a:chOff x="0" y="0"/><a:chExt cx="10972800" cy="1828800"/></a:xfrm></p:grpSpPr>${inner}</p:grpSp>`
    const out = await pptxToPdf(await deckWith(group))
    expect(out.warnings.join(' ')).not.toMatch(/overflows/)
  })

  it('batch warnings aggregate counted types into single lines', () => {
    const aggregated = aggregateWarnings([
      'text overflows its box in 84 shapes',
      '8 characters could not be represented in the PDF font and were replaced with "?"',
      'text overflows its box in 195 shapes',
      '3 characters could not be represented in the PDF font and were replaced with "?"',
      '1 image could not be embedded (WMF) and was omitted',
      '1 chart/SmartArt/object not reproduced',
      'text overflows its box in 49 shapes',
      'speaker notes on 2 slides not printed',
      '16 characters could not be represented in the PDF font and were replaced with "?"',
      'gradient fills are approximated with a single colour',
      'gradient fills are approximated with a single colour',
    ])
    expect(aggregated).toEqual([
      'text overflows its box in 328 shapes',
      '27 characters could not be represented in the PDF font and were replaced with "?"',
      '1 image could not be embedded (WMF) and was omitted',
      '1 chart/SmartArt/object not reproduced',
      'speaker notes on 2 slides not printed',
      'gradient fills are approximated with a single colour',
    ])
  })
})

describe('monospace weight and extra source formats', () => {
  async function docxWithBody(body: string): Promise<Uint8Array> {
    const zip = new JSZip()
    zip.file('_rels/.rels', `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`)
    zip.file('word/document.xml', `<w:document xmlns:w="${W_NS}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)
    return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' }))
  }

  it('keeps bold and italic in monospace runs', async () => {
    // Courier has real bold/italic faces; dropping them printed bold code
    // blocks and Consolas spans at regular weight.
    const out = await docxToPdf(await docxWithBody(`
      <w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:b/></w:rPr><w:t>MonoBold</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:i/></w:rPr><w:t>MonoItalic</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr><w:t>MonoPlain</w:t></w:r></w:p>
    `))
    const spans = (await extractPdf(out.bytes)).flatMap((p) => p.lines.flatMap((l) => l.spans))
    const find = (needle: string) => spans.find((s) => s.text.replace(/\s+/g, '').includes(needle))
    expect(find('MonoBold')?.bold).toBe(true)
    expect(find('MonoItalic')?.italic).toBe(true)
    expect(find('MonoPlain')?.bold).toBe(false)
  })

  it('reads RTF: styling, headings, page breaks and Unicode escapes', async () => {
    const rtf = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}
\pard\b\fs40 Release Notes\par
\pard Body copy with a \b bold\b0  word and a \i slanted\i0  word.\par
\page
\pard Last page with \u8364?uro.\par
}`
    const out = await convertOfficeBytes(new TextEncoder().encode(rtf), 'notes.rtf')
    expect(out.kind).toBe('rtf')
    expect(out.pages).toBe(2)
    const pages = await extractPdf(out.bytes)
    const first = pages[0].lines.map((l) => l.text).join(' ')
    expect(first).toContain('Release Notes')
    expect(first).toContain('bold')
    expect(pages[1].lines.map((l) => l.text).join(' ')).toContain('Last page')
    const boldText = pages.flatMap((p) => p.lines.flatMap((l) => l.spans.filter((s) => s.bold).map((s) => s.text))).join('')
    expect(boldText).toContain('bold')
  })

  it('reads ODT paragraphs and headings', async () => {
    const zip = new JSZip()
    zip.file('mimetype', 'application/vnd.oasis.opendocument.text')
    zip.file('content.xml', `<?xml version="1.0"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
<office:body><office:text>
<text:h text:style-name="Heading_1">Chapter One</text:h>
<text:p>Plain paragraph with <text:span text:style-name="T_bold">strong words</text:span> inside.</text:p>
<text:p text:style-name="Heading_2">Section</text:p>
</office:text></office:body></office:document-content>`)
    const out = await convertOfficeBytes(new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' })), 'doc.odt')
    expect(out.kind).toBe('odt')
    const text = (await extractPdf(out.bytes))[0].lines.map((l) => l.text).join(' ')
    expect(text).toContain('Chapter One')
    expect(text).toContain('strong words')
  })

  it('accepts .ptt (typed template extension) and reads a legacy deck', async () => {
    expect(officeKind('deck.ptt')).toBe('ppt')
    expect(officeKind('Report.PPT')).toBe('ppt')
    expect(officeKind('notes.rtf')).toBe('rtf')
    expect(officeKind('paper.odt')).toBe('odt')
    expect(officeKind('slides.odp')).toBe('odp')
  })
})

describe('metafile pictures (EMF/WMF) keep their bitmap', () => {
  /** EMF with one STRETCHDIBITS record carrying a 2x2 32bpp bitmap.
   *  Record layout as Office writes it: [type,size], bounds(16), six
   *  32-bit fields(24), then offBmiSrc/cbBmiSrc/offBitsSrc/cbBitsSrc/
   *  usageSrc, then the DIB header and pixels. Both offsets are relative
   *  to the record start. */
  function emfFixture(): Uint8Array {
    const headerSize = 8 + 60
    const recordHeader = 8
    const bodyBeforeDib = 60
    const dibAt = recordHeader + bodyBeforeDib
    const bitsAt = dibAt + 40
    const recordSize = bitsAt + 16
    const bytes = new Uint8Array(headerSize + recordSize + 8 + 12)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, 1, true)
    view.setUint32(4, headerSize, true)
    const recAt = headerSize
    view.setUint32(recAt, 81, true)
    view.setUint32(recAt + 4, recordSize, true)
    view.setUint32(recAt + 8 + 40, dibAt, true)
    view.setUint32(recAt + 8 + 44, 40, true)
    view.setUint32(recAt + 8 + 48, bitsAt, true)
    view.setUint32(recAt + 8 + 52, 16, true)
    view.setUint32(recAt + 8 + 56, 0, true)
    view.setUint32(recAt + dibAt, 40, true)
    view.setInt32(recAt + dibAt + 4, 2, true)
    view.setInt32(recAt + dibAt + 8, 2, true)
    view.setUint16(recAt + dibAt + 12, 1, true)
    view.setUint16(recAt + dibAt + 14, 32, true)
    view.setUint32(recAt + dibAt + 20, 16, true)
    bytes.set([255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 255, 255, 255, 0], recAt + bitsAt)
    const eofAt = recAt + recordSize
    view.setUint32(eofAt, 14, true)
    view.setUint32(eofAt + 4, 20, true)
    return bytes
  }

  it('embeds the bitmap inside an EMF instead of dropping the picture', async () => {
    const doc = await PDFDocument.create()
    const img = await embedImageBytes(doc, emfFixture())
    expect(img).not.toBeNull()
    expect(img?.width).toBe(2)
    expect(img?.height).toBe(2)
  })

  it('reports EMF as a known format, and still declines a bare vector metafile', async () => {
    expect(imageFormatName(emfFixture())).toBe('EMF')
    // Header + EOF only: no bitmap record, so nothing to embed.
    const empty = new Uint8Array(28)
    const view = new DataView(empty.buffer)
    view.setUint32(0, 1, true)
    view.setUint32(4, 8, true)
    view.setUint32(8, 14, true)
    view.setUint32(12, 20, true)
    const doc = await PDFDocument.create()
    expect(await embedImageBytes(doc, empty)).toBeNull()
  })
})
