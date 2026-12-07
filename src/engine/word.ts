/**
 * A Word document, written from paragraphs, tables and pictures.
 *
 * EPUB to PDF does not typeset a book itself. It reads the book, writes its text as a Word
 * document - the plainest one that says everything: paragraphs with their indents and spaces,
 * headings by their rank, lists, tables, pictures -, and hands that to the Office module, whose
 * typesetter is the one Word to PDF uses (book.ts). Nobody ever sees this document; it only has
 * to say exactly what is meant, in the way the converter reads it:
 *
 * - a heading is a paragraph in a style that has an outline level - the converter takes the
 *   bookmarks of the PDF from those, and from nothing else;
 * - there are two kinds of paragraph, ordinary text and the six ranks of heading, and what a
 *   paragraph or a run has that its kind has not - a size, an indent, a space - is written on
 *   it; nothing else is, because a book is tens of thousands of runs;
 * - the space between two paragraphs is written as space before the second one only: what is
 *   between them is then one number, whichever way a program adds spaces up;
 * - the sign of an item of a list - its bullet, its number - is text, with a tab after it, in
 *   a paragraph whose first line stands out: the converter counts the items of lists that
 *   follow each other as one list, and a list inside another of its kind would start the
 *   outer one again. Written as text, a number is the number the book gives it.
 *
 * Lengths are given in points here, and written in the units of the format.
 */
import type { PackagePart } from "./zip";

export type FontKind = "serif" | "sans" | "mono";

export interface WordText {
  kind: "text";
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  smallCaps: boolean;
  vertical: "super" | "sub" | null;
  /** The size of the letters. */
  size: number;
  font: FontKind;
  /** A web address this text leads to; null for ordinary text. */
  link: string | null;
}

export interface WordLineBreak {
  kind: "break";
}

export interface WordPicture {
  kind: "picture";
  /** Which of the document's pictures. */
  media: number;
  width: number;
  height: number;
  /** What the book says the picture shows. */
  alt: string;
}

export type WordInline = WordText | WordLineBreak | WordPicture;

export interface WordParagraph {
  kind: "paragraph";
  inlines: WordInline[];
  /** 1 to 6 for a heading, 0 for ordinary text. */
  heading: number;
  align: "left" | "center" | "right" | "both";
  indentLeft: number;
  indentRight: number;
  /** How far the first line is moved in; negative where it stands out to the left. */
  firstLine: number;
  spaceBefore: number;
  pageBreakBefore: boolean;
  /** Stay on the page of the paragraph that follows. */
  keepNext: boolean;
}

export interface WordCell {
  blocks: WordParagraph[];
  /** How many columns the cell takes. */
  span: number;
  /** Whether it begins a cell that goes on in the rows below, or is such a continuation. */
  merge: "none" | "start" | "continue";
}

export interface WordTable {
  kind: "table";
  rows: WordCell[][];
  /** The widths of the columns. */
  widths: number[];
  indentLeft: number;
  spaceBefore: number;
  /** Whether lines are drawn around the cells. */
  lines: boolean;
  /** How many of its first rows are its heading: they are repeated where the table goes on to another page. */
  headerRows: number;
}

export type WordBlock = WordParagraph | WordTable;

export interface WordMedia {
  extension: "png" | "jpeg" | "gif" | "bmp";
  data: Uint8Array;
}

export interface WordDocument {
  blocks: WordBlock[];
  media: WordMedia[];
  title: string;
  author: string;
  /** The language of the text as the book names it ("en", "fr-CA"); empty where it names none. */
  language: string;
  page: { width: number; height: number; margin: number };
  /** The size of ordinary text. */
  fontSize: number;
  /** Whether words may be divided at the end of a line. */
  hyphenate: boolean;
}

const FONTS: Record<FontKind, string> = { serif: "Liberation Serif", sans: "Liberation Sans", mono: "Liberation Mono" };

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The sizes of the six ranks of heading, as shares of the ordinary text - what a browser gives them. */
export const HEADING_SIZES = [2, 1.5, 1.17, 1, 0.83, 0.67] as const;

const twips = (points: number): number => Math.round(points * 20);
const halfPoints = (points: number): number => Math.max(2, Math.round(points * 2));
const emu = (points: number): number => Math.max(1, Math.round(points * 12700));

/** Text as it may stand in XML: the signs of the markup written out, and nothing XML does not allow. */
export function xmlText(text: string): string {
  let result = "";
  for (const letter of text) {
    const code = letter.codePointAt(0) ?? 0;
    if (letter === "&") {
      result += "&amp;";
    } else if (letter === "<") {
      result += "&lt;";
    } else if (letter === ">") {
      result += "&gt;";
    } else if (letter === '"') {
      result += "&quot;";
    } else if (code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code !== 0xfffe && code !== 0xffff && !(code >= 0xd800 && code <= 0xdfff))) {
      result += letter;
    } else {
      result += " ";
    }
  }
  return result;
}

/**
 * How a run differs from the text around it. What it has in common with it - the font of the
 * book, the size of its paragraph, upright and of ordinary weight - is not written: a book is
 * tens of thousands of runs, and the converter reads every letter of what is written here.
 */
function runProperties(run: WordText, document: WordDocument, heading: number): string {
  let xml = "";
  if (run.font !== "serif") {
    const font = FONTS[run.font];
    xml += `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`;
  }
  // The style of a heading is bold: there it is the ordinary weight that has to be said.
  if (heading > 0 ? !run.bold : run.bold) {
    xml += heading > 0 ? '<w:b w:val="0"/><w:bCs w:val="0"/>' : "<w:b/><w:bCs/>";
  }
  if (run.italic) {
    xml += "<w:i/><w:iCs/>";
  }
  if (run.smallCaps) {
    xml += "<w:smallCaps/>";
  }
  if (run.strike) {
    xml += "<w:strike/>";
  }
  const usual = heading > 0 ? document.fontSize * HEADING_SIZES[heading - 1] : document.fontSize;
  if (halfPoints(run.size) !== halfPoints(usual)) {
    const size = halfPoints(run.size);
    xml += `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`;
  }
  if (run.underline) {
    xml += '<w:u w:val="single"/>';
  }
  if (run.vertical) {
    xml += `<w:vertAlign w:val="${run.vertical === "super" ? "superscript" : "subscript"}"/>`;
  }
  return xml === "" ? "" : `<w:rPr>${xml}</w:rPr>`;
}

/** The text of a run: its tabs as tabs, everything else as it is. */
function runText(text: string): string {
  return text
    .split("\t")
    .map((piece) => (piece === "" ? "" : `<w:t xml:space="preserve">${xmlText(piece)}</w:t>`))
    .join("<w:tab/>");
}

interface Writing {
  /** The web addresses the text leads to, in the order they were first met. */
  links: string[];
  /** How many pictures were placed so far: each needs a number of its own. */
  placed: number;
}

function pictureXml(picture: WordPicture, writing: Writing): string {
  writing.placed += 1;
  const id = writing.placed;
  const wide = emu(picture.width);
  const high = emu(picture.height);
  const name = `Picture ${id}`;
  const says = picture.alt ? ` descr="${xmlText(picture.alt)}"` : "";
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${wide}" cy="${high}"/><wp:docPr id="${id}" name="${name}"${says}/>` +
    `<a:graphic xmlns:a="${DRAWING}/main"><a:graphicData uri="${DRAWING}/picture"><pic:pic xmlns:pic="${DRAWING}/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rIdM${picture.media + 1}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${wide}" cy="${high}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
  );
}

function paragraphXml(paragraph: WordParagraph, document: WordDocument, writing: Writing): string {
  const heading = paragraph.heading >= 1 && paragraph.heading <= 6 ? paragraph.heading : 0;
  let properties = "";
  if (heading > 0) {
    properties += `<w:pStyle w:val="Heading${heading}"/>`;
  }
  // The style of a heading stays with what follows it; any other paragraph says so itself.
  if (paragraph.keepNext !== heading > 0) {
    properties += paragraph.keepNext ? "<w:keepNext/>" : '<w:keepNext w:val="0"/>';
  }
  if (paragraph.pageBreakBefore) {
    properties += "<w:pageBreakBefore/>";
  }
  if (paragraph.spaceBefore > 0.05) {
    properties += `<w:spacing w:before="${twips(paragraph.spaceBefore)}" w:after="0" w:line="240" w:lineRule="auto"/>`;
  }
  if (paragraph.indentLeft > 0.05 || paragraph.indentRight > 0.05 || Math.abs(paragraph.firstLine) > 0.05) {
    const first = paragraph.firstLine >= 0 ? `w:firstLine="${twips(paragraph.firstLine)}"` : `w:hanging="${twips(-paragraph.firstLine)}"`;
    properties += `<w:ind w:left="${twips(Math.max(0, paragraph.indentLeft))}" w:right="${twips(Math.max(0, paragraph.indentRight))}" ${first}/>`;
  }
  if (paragraph.align !== "left") {
    properties += `<w:jc w:val="${paragraph.align}"/>`;
  }

  let content = "";
  let link: string | null = null;
  const closeLink = (): void => {
    if (link !== null) {
      content += "</w:hyperlink>";
      link = null;
    }
  };
  for (const inline of paragraph.inlines) {
    const wanted = inline.kind === "text" ? inline.link : null;
    if (wanted !== link) {
      closeLink();
      if (wanted !== null) {
        let index = writing.links.indexOf(wanted);
        if (index < 0) {
          index = writing.links.length;
          writing.links.push(wanted);
        }
        content += `<w:hyperlink r:id="rIdL${index + 1}" w:history="1">`;
        link = wanted;
      }
    }
    if (inline.kind === "text") {
      content += `<w:r>${runProperties(inline, document, heading)}${runText(inline.text)}</w:r>`;
    } else if (inline.kind === "break") {
      content += "<w:r><w:br/></w:r>";
    } else if (document.media[inline.media]) {
      content += pictureXml(inline, writing);
    }
  }
  closeLink();
  return `<w:p>${properties === "" ? "" : `<w:pPr>${properties}</w:pPr>`}${content}</w:p>`;
}

/** A paragraph that holds nothing and takes next to no room: the format wants one after a table. */
const SLIVER = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>';

function tableXml(table: WordTable, document: WordDocument, writing: Writing): string {
  const widths = table.widths.map(twips);
  const total = widths.reduce((sum, width) => sum + width, 0);
  const line = (side: string): string => `<w:${side} w:val="${table.lines ? "single" : "nil"}" w:sz="4" w:space="0" w:color="000000"/>`;
  let xml =
    `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:tblInd w:w="${twips(Math.max(0, table.indentLeft))}" w:type="dxa"/>` +
    `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(line).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>`;
  table.rows.forEach((row, index) => {
    xml += index < table.headerRows ? "<w:tr><w:trPr><w:tblHeader/></w:trPr>" : "<w:tr>";
    let column = 0;
    for (const cell of row) {
      const span = Math.max(1, Math.min(cell.span, widths.length - column));
      const width = widths.slice(column, column + span).reduce((sum, one) => sum + one, 0);
      column += span;
      xml +=
        `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
        (span > 1 ? `<w:gridSpan w:val="${span}"/>` : "") +
        (cell.merge === "start" ? '<w:vMerge w:val="restart"/>' : cell.merge === "continue" ? "<w:vMerge/>" : "") +
        "</w:tcPr>";
      xml += cell.blocks.length > 0 ? cell.blocks.map((block) => paragraphXml(block, document, writing)).join("") : "<w:p/>";
      xml += "</w:tc>";
    }
    xml += "</w:tr>";
  });
  return `${xml}</w:tbl>`;
}

function stylesXml(document: WordDocument): string {
  const size = halfPoints(document.fontSize);
  const font = FONTS.serif;
  const language = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(document.language) ? document.language : "";
  let xml =
    `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` +
    (language ? `<w:lang w:val="${language}" w:eastAsia="${language}" w:bidi="${language}"/>` : "") +
    '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>';
  HEADING_SIZES.forEach((share, index) => {
    const heading = halfPoints(document.fontSize * share);
    xml +=
      `<w:style w:type="paragraph" w:styleId="Heading${index + 1}"><w:name w:val="heading ${index + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
      `<w:pPr><w:keepNext/><w:outlineLvl w:val="${index}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="${heading}"/><w:szCs w:val="${heading}"/></w:rPr></w:style>`;
  });
  return `${xml}</w:styles>`;
}

/**
 * The parts of the document, ready for an archive (zip.ts, `buildPackage`), and how many bytes
 * its text is in them - which is what the memory of its conversion goes by (limits.ts).
 */
export function wordParts(document: WordDocument): { parts: PackagePart[]; textBytes: number } {
  const encoder = new TextEncoder();
  const writing: Writing = { links: [], placed: 0 };

  let body = "";
  document.blocks.forEach((block, index) => {
    if (block.kind === "paragraph") {
      body += paragraphXml(block, document, writing);
      return;
    }
    if (block.spaceBefore > 0) {
      // A table has no space before it of its own: a paragraph without height carries it.
      body += `<w:p><w:pPr><w:spacing w:before="${twips(block.spaceBefore)}" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`;
    }
    body += tableXml(block, document, writing);
    const next = document.blocks[index + 1];
    if (!next || next.kind === "table") {
      body += SLIVER;
    }
  });
  if (document.blocks.length === 0) {
    body += "<w:p/>";
  }
  const { width, height, margin } = document.page;
  const section =
    `<w:sectPr><w:pgSz w:w="${twips(width)}" w:h="${twips(height)}"${width > height ? ' w:orient="landscape"' : ""}/>` +
    `<w:pgMar w:top="${twips(margin)}" w:right="${twips(margin)}" w:bottom="${twips(margin)}" w:left="${twips(margin)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
  const main =
    `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${DRAWING}/wordprocessingDrawing"><w:body>${body}${section}</w:body></w:document>`;

  const kinds = [...new Set(document.media.map((media) => media.extension))];
  const types =
    `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    kinds.map((kind) => `<Default Extension="${kind}" ContentType="image/${kind}"/>`).join("") +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
  const relations =
    `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="${PACKAGE}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const ofTheDocument =
    `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` +
    document.media.map((media, index) => `<Relationship Id="rIdM${index + 1}" Type="${R}/image" Target="media/image${index + 1}.${media.extension}"/>`).join("") +
    writing.links.map((address, index) => `<Relationship Id="rIdL${index + 1}" Type="${R}/hyperlink" Target="${xmlText(address)}" TargetMode="External"/>`).join("") +
    "</Relationships>";
  const settings = `${HEAD}<w:settings xmlns:w="${W}">${document.hyphenate ? "<w:autoHyphenation/>" : ""}<w:defaultTabStop w:val="720"/></w:settings>`;
  const core =
    `${HEAD}<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    (document.title ? `<dc:title>${xmlText(document.title)}</dc:title>` : "") +
    (document.author ? `<dc:creator>${xmlText(document.author)}</dc:creator>` : "") +
    (document.language ? `<dc:language>${xmlText(document.language)}</dc:language>` : "") +
    "</cp:coreProperties>";

  const mainBytes = encoder.encode(main);
  const parts: PackagePart[] = [
    { name: "[Content_Types].xml", data: encoder.encode(types) },
    { name: "_rels/.rels", data: encoder.encode(relations) },
    { name: "word/document.xml", data: mainBytes },
    { name: "word/_rels/document.xml.rels", data: encoder.encode(ofTheDocument) },
    { name: "word/styles.xml", data: encoder.encode(stylesXml(document)) },
    { name: "word/settings.xml", data: encoder.encode(settings) },
    { name: "docProps/core.xml", data: encoder.encode(core) },
    ...document.media.map((media, index) => ({ name: `word/media/image${index + 1}.${media.extension}`, data: media.data })),
  ];
  return { parts, textBytes: mainBytes.length };
}
