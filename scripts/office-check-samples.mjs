// The Office documents of the engine check that are written here, each with the bytes it
// consists of (scripts/engine-check-cases.mjs, scripts/make-engine-reference.mjs): tables of
// text in the ways programs store them, a document in Chinese, Japanese and Korean, and the
// files a tool has to turn away - an old format, a document under a password, a file that is
// no document, and documents of which a part is damaged or missing.
//
// Three more are written here for what was corrected after the converter met documents of
// Microsoft (docs/18-phase-4a-verification.md): headings, small capitals and fonts that are not
// at hand in a Word document; amounts in the currency of a country in a workbook; and a
// presentation whose first layout hides the shapes of its master.
//
// The other Office documents of the check are taken from the set the converter was measured
// with (scripts/make-office-samples.py): OFFICE_SET names them.

/** The documents that come from the set of scripts/make-office-samples.py, under the names they have there. */
export const OFFICE_SET = [
  // Word: the five families that have stand-ins and a font nobody has; footnotes; a picture
  // that text flows around; a chart; tables.
  "word-fonts.docx",
  "word-footnotes.docx",
  "word-wrapped-picture.docx",
  "word-chart.docx",
  "word-tables.docx",
  // Text boxes that are placed on the page: the tool says that such a document may come out differently.
  "word-boxes.docx",
  // Excel: number formats; three charts; a chart saved without its numbers; a hidden sheet;
  // a sheet that sets up how it prints.
  "excel-numbers-more.xlsx",
  "excel-chart.xlsx",
  "excel-chart-bare.xlsx",
  "excel-sheets.xlsx",
  "excel-print.xlsx",
  // PowerPoint: a hidden slide; a presentation saved as a show; pictures; a chart.
  "ppt-wide-hidden.pptx",
  "ppt-show.ppsx",
  "ppt-pictures.pptx",
  "ppt-chart.pptx",
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/**
 * A ZIP archive of files that are stored, not compressed, all dated 1 December 2026: the same
 * bytes whenever it is written. `spoil` names a file whose content is changed after its checksum
 * was taken - a part that is not what the archive says of it.
 */
function archive(files, spoil = null) {
  const parts = [];
  const directory = [];
  let offset = 0;
  const time = 0;
  const day = ((2026 - 1980) << 9) | (12 << 5) | 1;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const label = Buffer.from(name, "utf8");
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(label.length, 26);
    const stored = Buffer.from(data);
    if (name === spoil) {
      // A few letters in the middle become other letters: the same length, another checksum.
      for (let at = Math.floor(stored.length / 2); at < Math.floor(stored.length / 2) + 8 && at < stored.length; at += 1) {
        stored[at] ^= 0x01;
      }
    }
    parts.push(local, label, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(label.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, label);
    offset += 30 + label.length + data.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listed, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";

/** The smallest Word document there is: its body, and the two parts that say what is what. */
function wordDocument(paragraphs) {
  const body = paragraphs.map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join("");
  return {
    "[Content_Types].xml": `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  };
}

/** A workbook that names one sheet - and holds it, or does not. */
function workbook(withItsSheet) {
  return {
    "[Content_Types].xml": `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${OFFICE}/relationships"><sheets><sheet name="Figures" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ...(withItsSheet
      ? {
          "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Figures</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>`,
        }
      : {}),
  };
}

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const SLIDES = "http://schemas.openxmlformats.org/presentationml/2006/main";
const SHEETS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/**
 * A Word document with styles and a font table: headings as their styles state them - one that
 * states nothing, one of the kind Word has made since 2013 (light, blue, not bold), a bold
 * one -, small capitals a run asks for and small capitals a style asks for, and text in fonts
 * this application has no face of. Three of those fonts are invented: only the font table of
 * the document says what kind they are of.
 */
function wordLooks() {
  const run = (text, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = (runs, style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${runs}</w:p>`;
  const font = (name) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}" w:cs="${name}"/>`;
  const style = (id, name, inside) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${inside}</w:style>`;
  const listed = (name, family, pitch) => `<w:font w:name="${name}"><w:family w:val="${family}"/><w:pitch w:val="${pitch}"/></w:font>`;
  const body = [
    paragraph(run("A heading whose style states nothing"), "Heading1"),
    paragraph(run("Words of the body under the first heading.")),
    paragraph(run("A heading that is light, blue and not bold"), "Heading2"),
    paragraph(run("Words of the body under the second heading.")),
    paragraph(run("A heading whose style is bold"), "Heading3"),
    paragraph(run("Words of the body under the third heading.")),
    paragraph(run("Plain words, then ") + run("Small Capitals of a Run", "<w:smallCaps/>") + run(", then plain words again.")),
    paragraph(run("Small Capitals of a Style"), "Reference"),
    paragraph(run("A title in Arial Black", `${font("Arial Black")}<w:sz w:val="36"/>`)),
    paragraph(run("A line in Gill Sans MT, which is as narrow as Calibri.", font("Gill Sans MT"))),
    paragraph(run("A line in Constantia, which is as wide as Cambria.", font("Constantia"))),
    paragraph(run("A line in Courier, which is typewriter type.", font("Courier"))),
    paragraph(run("A line in Quillon, of which only the font table says that it has no serifs.", font("Quillon"))),
    paragraph(run("A line in Marlowe Text, of which it says that it has serifs.", font("Marlowe Text"))),
    paragraph(run("A line in Tickertape, of which it says that every letter is as wide as the next.", font("Tickertape"))),
  ].join("");
  return {
    "[Content_Types].xml": `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${OFFICE}/relationships/fontTable" Target="fontTable.xml"/></Relationships>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${WORD}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml":
      `${XML}<w:styles xmlns:w="${WORD}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
      style("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>') +
      style("Heading2", "heading 2", '<w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri Light" w:hAnsi="Calibri Light"/><w:color w:val="2F5496"/><w:sz w:val="32"/></w:rPr>') +
      style("Heading3", "heading 3", '<w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr>') +
      style("Reference", "Subtle Reference Paragraph", '<w:rPr><w:smallCaps/><w:color w:val="5A5A5A"/></w:rPr>') +
      `</w:styles>`,
    "word/fontTable.xml": `${XML}<w:fonts xmlns:w="${WORD}">${listed("Calibri", "swiss", "variable")}${listed("Quillon", "swiss", "variable")}${listed("Marlowe Text", "roman", "variable")}${listed("Tickertape", "modern", "fixed")}</w:fonts>`,
  };
}

/**
 * A workbook of amounts in the formats the dialogue "Format Cells" writes for the currency of a
 * country: the accounting format of the dollar, the euro after its amount, the pound before it.
 */
function workbookOfCurrencies() {
  const formats = [
    '_([$$-409]* #,##0.00_);_([$$-409]* \\(#,##0.00\\);_([$$-409]* &quot;-&quot;??_);_(@_)',
    "#,##0.00\\ [$\u20ac-407]",
    "[$\u00a3-809]#,##0.00",
  ];
  const amounts = [1170, -312.5, 0, 2607.15];
  const letters = ["B", "C", "D"];
  const rows = amounts
    .map((amount, index) => `<row r="${index + 2}"><c r="A${index + 2}" t="inlineStr"><is><t>Amount ${index + 1}</t></is></c>${letters.map((letter, at) => `<c r="${letter}${index + 2}" s="${at + 1}"><v>${amount}</v></c>`).join("")}</row>`)
    .join("");
  return {
    "[Content_Types].xml": `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="${SHEETS}" xmlns:r="${OFFICE}/relationships"><sheets><sheet name="Amounts" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE}/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml":
      `${XML}<styleSheet xmlns="${SHEETS}"><numFmts count="3">${formats.map((format, index) => `<numFmt numFmtId="${164 + index}" formatCode="${format}"/>`).join("")}</numFmts>` +
      `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${formats.map((_, index) => `<xf numFmtId="${164 + index}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join("")}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/worksheets/sheet1.xml":
      `${XML}<worksheet xmlns="${SHEETS}"><cols><col min="1" max="1" width="12.7109375" customWidth="1"/><col min="2" max="4" width="15.7109375" customWidth="1"/></cols><sheetData>` +
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Amount</t></is></c><c r="B1" t="inlineStr"><is><t>Dollars</t></is></c><c r="C1" t="inlineStr"><is><t>Euros</t></is></c><c r="D1" t="inlineStr"><is><t>Pounds</t></is></c></row>${rows}` +
      `</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="1" orientation="portrait"/></worksheet>`,
  };
}

/**
 * A presentation of two slides. Its master carries a band across the foot of every slide; its
 * first layout hides the shapes of the master ("Hide background graphics"), carries a mark of its
 * own, and a frame that has neither fill nor line; its second layout sets its titles in small
 * capitals. The first slide holds a placeholder nobody wrote into.
 */
function presentationWithALayoutThatHidesItsMaster() {
  const spaces = `xmlns:a="${DRAWING}" xmlns:r="${OFFICE}/relationships" xmlns:p="${SLIDES}"`;
  const tree = (shapes) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;
  const place = (x, y, width, height) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm>`;
  const paragraphs = (text, properties = "") => (text === null ? '<a:p><a:endParaRPr lang="en-US"/></a:p>' : `<a:p><a:r><a:rPr lang="en-US"${properties}/><a:t>${text}</a:t></a:r></a:p>`);
  const placeholder = (id, kind, text, frame = "", listStyle = "") =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Placeholder ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${kind}/></p:nvPr></p:nvSpPr><p:spPr>${frame}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${listStyle}</a:lstStyle>${paragraphs(text)}</p:txBody></p:sp>`;
  const shape = (id, name, frame, paint, text) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${frame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${paint}</p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/>${text}</p:txBody></p:sp>`;
  const titleFrame = place(457200, 274638, 8229600, 1143000);
  const bodyFrame = place(457200, 1600200, 8229600, 3962400);
  const white = '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>';
  const layout = (attributes, shapes) => `${XML}<p:sldLayout ${spaces}${attributes}>${tree(shapes)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const slide = (shapes) => `${XML}<p:sld ${spaces}>${tree(shapes)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const related = (entries) => `${XML}<Relationships xmlns="${PACKAGE}/relationships">${entries.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${OFFICE}/relationships/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
  const level = (inside) => `<a:lvl1pPr marL="0" indent="0" algn="l"><a:buNone/>${inside}</a:lvl1pPr>`;
  const colour = (name, value) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
  const thrice = (inside) => inside.repeat(3);
  const part = (name, kind) => `<Override PartName="/ppt/${name}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`;
  return {
    "[Content_Types].xml":
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      part("presentation.xml", "presentationml.presentation.main") +
      part("slideMasters/slideMaster1.xml", "presentationml.slideMaster") +
      part("slideLayouts/slideLayout1.xml", "presentationml.slideLayout") +
      part("slideLayouts/slideLayout2.xml", "presentationml.slideLayout") +
      part("slides/slide1.xml", "presentationml.slide") +
      part("slides/slide2.xml", "presentationml.slide") +
      part("theme/theme1.xml", "theme") +
      `</Types>`,
    "_rels/.rels": related([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `${XML}<p:presentation ${spaces}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": related([
      ["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
      ["rId2", "slide", "slides/slide1.xml"],
      ["rId3", "slide", "slides/slide2.xml"],
      ["rId4", "theme", "theme/theme1.xml"],
    ]),
    "ppt/slideMasters/slideMaster1.xml":
      `${XML}<p:sldMaster ${spaces}><p:cSld><p:bg><p:bgPr>${white}<a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
      placeholder(2, 'type="title"', "The title of the master", `${titleFrame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`) +
      placeholder(3, 'type="body" idx="1"', "The text of the master", `${bodyFrame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`) +
      shape(4, "Band", place(0, 6400800, 9144000, 457200), '<a:solidFill><a:srgbClr val="1F4E79"/></a:solidFill>', `<a:p><a:r><a:rPr lang="en-US" sz="1400">${white}</a:rPr><a:t>Band of the master</a:t></a:r></a:p>`) +
      `</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>` +
      `<p:txStyles><p:titleStyle>${level('<a:defRPr sz="3600"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr>')}</p:titleStyle>` +
      `<p:bodyStyle>${level('<a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr>')}</p:bodyStyle>` +
      `<p:otherStyle>${level('<a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr>')}</p:otherStyle></p:txStyles></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": related([
      ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["rId2", "slideLayout", "../slideLayouts/slideLayout2.xml"],
      ["rId3", "theme", "../theme/theme1.xml"],
    ]),
    "ppt/slideLayouts/slideLayout1.xml": layout(
      ' showMasterSp="0" preserve="1"',
      placeholder(2, 'type="title"', "The title of the first layout") +
        placeholder(3, 'type="body" idx="1"', "The text of the first layout") +
        shape(4, "Mark", place(457200, 5791200, 4572000, 381000), '<a:solidFill><a:srgbClr val="C55A11"/></a:solidFill>', `<a:p><a:r><a:rPr lang="en-US" sz="1400">${white}</a:rPr><a:t>Mark of the first layout</a:t></a:r></a:p>`) +
        // Neither fill nor line: where text may go, and nothing to see.
        shape(5, "Frame", place(5486400, 5410200, 3200400, 762000), "", '<a:p><a:endParaRPr lang="en-US"/></a:p>'),
    ),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": related([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
    "ppt/slideLayouts/slideLayout2.xml": layout(
      ' preserve="1"',
      placeholder(2, 'type="title"', "The title of the second layout", "", level('<a:defRPr sz="4000" b="1" cap="small"/>')) + placeholder(3, 'type="body" idx="1"', "The text of the second layout"),
    ),
    "ppt/slideLayouts/_rels/slideLayout2.xml.rels": related([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
    // The first slide: a title, and a placeholder for text nobody wrote into.
    "ppt/slides/slide1.xml": slide(placeholder(2, 'type="title"', "A slide whose layout hides the master") + placeholder(3, 'type="body" idx="1"', null)),
    "ppt/slides/_rels/slide1.xml.rels": related([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]),
    "ppt/slides/slide2.xml": slide(placeholder(2, 'type="title"', "A Title in Small Capitals") + placeholder(3, 'type="body" idx="1"', "Words of the second slide, above the band of its master.")),
    "ppt/slides/_rels/slide2.xml.rels": related([["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"]]),
    "ppt/theme/theme1.xml":
      `${XML}<a:theme xmlns:a="${DRAWING}" name="Plain"><a:themeElements><a:clrScheme name="Plain">${colour("dk1", "000000")}${colour("lt1", "FFFFFF")}${colour("dk2", "1F4E79")}${colour("lt2", "E7E6E6")}` +
      `${colour("accent1", "4472C4")}${colour("accent2", "ED7D31")}${colour("accent3", "A5A5A5")}${colour("accent4", "FFC000")}${colour("accent5", "5B9BD5")}${colour("accent6", "70AD47")}${colour("hlink", "0563C1")}${colour("folHlink", "954F72")}</a:clrScheme>` +
      // Two families this application has no face of, named without a word about their kind.
      `<a:fontScheme name="Plain"><a:majorFont><a:latin typeface="Tw Cen MT"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Gill Sans MT"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
      `<a:fmtScheme name="Plain"><a:fillStyleLst>${thrice('<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>')}</a:fillStyleLst><a:lnStyleLst>${thrice('<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>')}</a:lnStyleLst>` +
      `<a:effectStyleLst>${thrice("<a:effectStyle><a:effectLst/></a:effectStyle>")}</a:effectStyleLst><a:bgFillStyleLst>${thrice('<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>')}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  };
}

/** The first bytes of the container Office wrote before 2007 - and still writes for a document under a password. */
const OLD_CONTAINER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export const OFFICE_WRITTEN = {
  // A table as a spreadsheet program exports it: a comma between the fields, quotation marks
  // around a field that holds a comma, a quotation mark or a line break, numbers that must not
  // be read as numbers (a leading zero), an empty field.
  "table.csv": () =>
    Buffer.from(
      [
        "Name,City,Joined,Balance,Note",
        '"Lovelace, Ada",London,1843-10-05,"1,234.50","First ""program"", for the Analytical Engine"',
        'Grace Hopper,New York,1952-05-01,0042,"Two',
        'lines in one field"',
        "Zoë Müller,Zürich,2019-03-15,-17.3,",
        "",
      ].join("\r\n"),
      "utf8",
    ),
  // The same kind of table as a program in Western Europe stores it: a semicolon between the
  // fields, a comma in the numbers, and the code page of Windows, which has the euro sign.
  "prices-windows.csv": () => {
    const beyond = { "€": 0x80, "–": 0x96 };
    const text = "Artikel;Preis;Menge\r\nKäse – jung;3,50 €;12\r\nBrötchen;0,45 €;120\r\nCrème fraîche;1,89 €;7\r\n";
    return Buffer.from([...text].map((character) => beyond[character] ?? character.charCodeAt(0)));
  },
  // And as Excel stores "Unicode text": two bytes a letter with their mark, a tab between the fields.
  "names-utf16.csv": () => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Name\tLand\tΕλληνικά\r\nZoë\tSchweiz\tΑθήνα\r\nИван\tРоссия\tΘεσσαλονίκη\r\n", "utf16le")]),
  // Chinese, Japanese and Korean: the font for them is fetched with the first such text.
  "east-asian.csv": () => Buffer.from("Language,Sentence\r\nChinese,敏捷的棕色狐狸跳过懒狗\r\nJapanese,いろはにほへと ちりぬるを\r\nKorean,다람쥐 헌 쳇바퀴에 타고파\r\n", "utf8"),
  "east-asian.docx": () => archive(wordDocument(["Three sentences in East Asian scripts.", "中文：敏捷的棕色狐狸跳过懒狗。", "日本語：いろはにほへと ちりぬるを。", "한국어: 다람쥐 헌 쳇바퀴에 타고파."])),
  // A document in the format Word wrote before 2007, whatever it is called.
  "old-format.doc": () => Buffer.concat([OLD_CONTAINER, Buffer.alloc(1528)]),
  // A workbook under a password: the old container, with the part that holds the document encrypted.
  "under-a-password.xlsx": () => Buffer.concat([OLD_CONTAINER, Buffer.alloc(1016), Buffer.from("EncryptedPackage", "utf16le"), Buffer.alloc(480)]),
  // Text that was given the name of a workbook.
  "not-a-workbook.xlsx": () => Buffer.from("This is a text file that was given the name of a workbook.\r\n", "utf8"),
  // An archive of something else under the name of a presentation.
  "an-archive.pptx": () => archive({ "readme.txt": "An archive that holds no presentation." }),
  // A Word document whose body is not what the archive says of it: a few of its bytes have changed.
  "damaged.docx": () => archive(wordDocument(["A paragraph of a document that was damaged on its way.", "Its second paragraph."]), "word/document.xml"),
  // A workbook that names a sheet the archive does not hold.
  "sheet-missing.xlsx": () => archive(workbook(false)),
  // What was corrected after the converter met documents of Microsoft.
  "word-looks.docx": () => archive(wordLooks()),
  "excel-currencies.xlsx": () => archive(workbookOfCurrencies()),
  "ppt-master-hidden.pptx": () => archive(presentationWithALayoutThatHidesItsMaster()),
};
