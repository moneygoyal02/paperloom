/**
 * A .csv file as a workbook.
 *
 * A .csv file is a table written as text: a line a row, the fields of a row apart by a comma, a
 * semicolon or a tab, a field in quotation marks where it holds one of those itself. It is no
 * workbook, and the converter does not read it. So Excel to PDF reads it here and writes the
 * workbook the converter is given: one sheet, every field as the text it is - nothing is
 * taken for a number or a date and written another way -, columns as wide as their longest
 * field up to a limit beyond which a field is wrapped, thin lines between the cells, and the
 * sheet on landscape paper, or made smaller to the width of a page, where it is too wide for
 * an upright one.
 *
 * Nothing here knows about workers or the converter: the same code runs in the tests.
 */
import { EngineError } from "./protocol";
import { crc32 } from "./zip";

export interface CsvTable {
  rows: string[][];
  /** The most fields a row has. */
  columns: number;
  /** What stands between two fields. */
  delimiter: string;
  /** How the bytes of the file were read as text. */
  encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
}

/** A sheet of Excel has no more rows and columns than this. */
const MOST_ROWS = 1_048_576;
const MOST_COLUMNS = 16_384;
const DELIMITERS = [",", ";", "\t", "|"];

/** The text of a file, by the mark at its beginning or by what its bytes look like. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: CsvTable["encoding"] } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  // Without a mark: text of two bytes a letter has a zero in every second byte for plain letters.
  const looked = Math.min(bytes.length - (bytes.length % 2), 4096);
  if (looked >= 8) {
    let evenZeros = 0;
    let oddZeros = 0;
    for (let at = 0; at < looked; at += 2) {
      evenZeros += bytes[at] === 0 ? 1 : 0;
      oddZeros += bytes[at + 1] === 0 ? 1 : 0;
    }
    const pairs = looked / 2;
    if (oddZeros > pairs * 0.4 && evenZeros < pairs * 0.1) {
      return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "utf-16le" };
    }
    if (evenZeros > pairs * 0.4 && oddZeros < pairs * 0.1) {
      return { text: new TextDecoder("utf-16be").decode(bytes), encoding: "utf-16be" };
    }
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    // Not UTF-8: the Western European page of Windows, which is what such files usually are.
    return { text: fromWindows1252(bytes), encoding: "windows-1252" };
  }
}

/**
 * The 32 characters the Western European code page of Windows has where Latin-1 has control
 * characters - the euro sign, the dashes, the typographic quotation marks. (Five of the places
 * are empty there; they stay what Latin-1 has.)
 */
const WINDOWS_1252 =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/**
 * Text in that code page. Written out here instead of left to `TextDecoder`: Node.js reads
 * "windows-1252" as Latin-1 and loses those 32 characters, and a table must not come out
 * differently in a test than in a browser.
 */
function fromWindows1252(bytes: Uint8Array): string {
  const units = new Uint16Array(bytes.length);
  for (let at = 0; at < bytes.length; at += 1) {
    const byte = bytes[at];
    units[at] = byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252.charCodeAt(byte - 0x80) : byte;
  }
  // The units are in the byte order of this machine.
  const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  return new TextDecoder(littleEndian ? "utf-16le" : "utf-16be").decode(units);
}

/** The rows of a text, with `delimiter` between the fields. At most `most` rows are read. */
function rowsOf(text: string, delimiter: string, most: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  // Whether the field has begun: a quotation mark opens a field only at its beginning.
  let begun = false;
  const endRow = (): void => {
    row.push(field);
    rows.push(row);
    row = [];
    field = "";
    begun = false;
  };
  for (let at = 0; at < text.length; at += 1) {
    const letter = text[at];
    if (quoted) {
      if (letter === '"') {
        if (text[at + 1] === '"') {
          field += '"';
          at += 1;
        } else {
          quoted = false;
        }
      } else {
        field += letter;
      }
      continue;
    }
    if (letter === '"' && !begun) {
      quoted = true;
      begun = true;
    } else if (letter === delimiter) {
      row.push(field);
      field = "";
      begun = false;
    } else if (letter === "\n" || letter === "\r") {
      if (letter === "\r" && text[at + 1] === "\n") {
        at += 1;
      }
      endRow();
      if (rows.length >= most) {
        return rows;
      }
    } else {
      field += letter;
      begun = true;
    }
  }
  // The last line, where the file does not end with the end of a line.
  if (begun || field !== "" || row.length > 0) {
    endRow();
  }
  return rows;
}

/**
 * What stands between the fields of a text: of the comma, the semicolon, the tab and the bar,
 * the one that gives the first rows the same number of fields, and the most of them.
 */
export function delimiterOf(text: string): string {
  let best = DELIMITERS[0];
  let bestScore = 0;
  for (const candidate of DELIMITERS) {
    const sample = rowsOf(text.slice(0, 64 * 1024), candidate, 50).filter((row) => row.length > 1 || row[0] !== "");
    if (sample.length === 0) {
      continue;
    }
    const counts = new Map<number, number>();
    for (const row of sample) {
      counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
    }
    const [fields, rows] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    // One field a row is what every candidate gives a text that does not use it.
    const score = fields > 1 ? (rows / sample.length) * 1000 + fields : 0;
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/** Read a .csv file. `name` is for the answer to a file that cannot be used. */
export function readCsv(bytes: Uint8Array, name: string): CsvTable {
  const { text: decoded, encoding } = decodeText(bytes);
  let text = decoded;
  // Excel writes, and reads, a first line that names the delimiter: "sep=;".
  let delimiter: string | null = null;
  const named = /^sep=(.)\r?\n/.exec(text);
  if (named) {
    delimiter = named[1];
    text = text.slice(named[0].length);
  }
  delimiter ??= delimiterOf(text);
  const rows = rowsOf(text, delimiter, MOST_ROWS + 1);
  // Empty lines at the end are no rows.
  while (rows.length > 0 && rows[rows.length - 1].every((field) => field === "")) {
    rows.pop();
  }
  const columns = rows.reduce((most, row) => Math.max(most, row.length), 0);
  if (rows.length === 0 || columns === 0) {
    throw new EngineError({ code: "CORRUPT_FILE", message: `“${name}” holds no rows.`, detail: { file: name } });
  }
  if (rows.length > MOST_ROWS || columns > MOST_COLUMNS) {
    throw new EngineError({
      code: "LIMIT_EXCEEDED",
      message: `“${name}” has more rows or columns than a sheet can hold (${MOST_ROWS.toLocaleString("en-US")} rows, ${MOST_COLUMNS.toLocaleString("en-US")} columns).`,
      detail: { file: name, rows: rows.length, columns },
    });
  }
  return { rows, columns, delimiter, encoding };
}

// --------------------------------------------------------------------------- the workbook

/** A column is at least and at most this many characters wide; a longer field is wrapped. */
const NARROWEST = 6;
const WIDEST = 60;
/** What the converter prints a character of a column's width as, in points (docs/17-phase-4-plan.md, section 5.3). */
const POINTS_A_CHARACTER = 6;
/** The paper, in points, and the margins Excel calls "Normal". */
const PAPER = { a4: { width: 595.3, height: 841.9, code: 9 }, letter: { width: 612, height: 792, code: 1 } } as const;
const SIDE_MARGINS = 2 * 0.7 * 72;

/** Something written as a number: digits with their signs, separators, and a sign of percent or money. */
const LIKE_A_NUMBER = /^[-+(]?\s*[$€£¥₹]?\s*\d[\d\s.,'\u00a0]*(?:[eE][-+]?\d+)?\)?\s*(?:%|[$€£¥₹])?$/;

/** How wide a text is in characters: the letters of Chinese, Japanese and Korean take two. */
function widthOf(text: string): number {
  let longest = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    let width = 0;
    for (const letter of line) {
      const code = letter.codePointAt(0) ?? 0;
      width += (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xff60) ? 2 : 1;
    }
    longest = Math.max(longest, width);
  }
  return longest;
}

/** Text as it may stand in a file of XML: the three signs written out, and no character XML does not allow. */
function escaped(text: string): string {
  let result = "";
  for (const letter of text) {
    const code = letter.codePointAt(0) ?? 0;
    if (letter === "&") {
      result += "&amp;";
    } else if (letter === "<") {
      result += "&lt;";
    } else if (letter === ">") {
      result += "&gt;";
    } else if (code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code !== 0xfffe && code !== 0xffff && !(code >= 0xd800 && code <= 0xdfff))) {
      result += letter;
    } else {
      result += " ";
    }
  }
  return result;
}

/** The name of a column: A to Z, then AA and so on. */
function columnName(index: number): string {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

export interface Part {
  name: string;
  text: string;
}

/** An archive of files that are stored as they are - a workbook is one -, as bytes. The same parts give the same bytes. */
export function storedArchive(parts: Part[]): Uint8Array {
  const encoder = new TextEncoder();
  const files = parts.map((part) => ({ name: encoder.encode(part.name), data: encoder.encode(part.text) }));
  const directorySize = files.reduce((sum, file) => sum + 46 + file.name.length, 0);
  const size = files.reduce((sum, file) => sum + 30 + file.name.length + file.data.length, 0) + directorySize + 22;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const directory: Array<{ at: number; checksum: number; file: (typeof files)[number] }> = [];
  let at = 0;
  for (const file of files) {
    const checksum = crc32(file.data);
    directory.push({ at, checksum, file });
    view.setUint32(at, 0x04034b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 0x0800, true); // names are UTF-8
    view.setUint32(at + 14, checksum, true);
    view.setUint32(at + 18, file.data.length, true);
    view.setUint32(at + 22, file.data.length, true);
    view.setUint16(at + 26, file.name.length, true);
    bytes.set(file.name, at + 30);
    bytes.set(file.data, at + 30 + file.name.length);
    at += 30 + file.name.length + file.data.length;
  }
  const directoryStart = at;
  for (const entry of directory) {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, 0x0800, true);
    view.setUint32(at + 16, entry.checksum, true);
    view.setUint32(at + 20, entry.file.data.length, true);
    view.setUint32(at + 24, entry.file.data.length, true);
    view.setUint16(at + 28, entry.file.name.length, true);
    view.setUint32(at + 42, entry.at, true);
    bytes.set(entry.file.name, at + 46);
    at += 46 + entry.file.name.length;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, files.length, true);
  view.setUint16(at + 10, files.length, true);
  view.setUint32(at + 12, directorySize, true);
  view.setUint32(at + 16, directoryStart, true);
  return bytes;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const STYLES =
  `${XML}<styleSheet xmlns="${MAIN}">` +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  // Every field is text ("@"): at the left, or at the right where it is written as a number.
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top" wrapText="1"/></xf></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export interface WorkbookSettings {
  paper: keyof typeof PAPER;
}

/** How a table is put on paper: upright, on its side, or on its side and made smaller to the width of a page. */
export function layoutOf(widths: number[], paper: keyof typeof PAPER): { landscape: boolean; fitted: boolean } {
  const wide = widths.reduce((sum, width) => sum + width, 0) * POINTS_A_CHARACTER;
  if (wide <= PAPER[paper].width - SIDE_MARGINS) {
    return { landscape: false, fitted: false };
  }
  return { landscape: true, fitted: wide > PAPER[paper].height - SIDE_MARGINS };
}

/** The workbook of a table: one sheet with every field as text. */
export function workbookOf(table: CsvTable, settings: WorkbookSettings): Uint8Array {
  const widths = new Array<number>(table.columns).fill(NARROWEST);
  for (const row of table.rows) {
    row.forEach((field, column) => {
      widths[column] = Math.min(WIDEST, Math.max(widths[column], widthOf(field) + 2));
    });
  }
  const { landscape, fitted } = layoutOf(widths, settings.paper);

  // Every text once, in the order it is first met; the cells name it by its number.
  const numbers = new Map<string, number>();
  const texts: string[] = [];
  const sheet: string[] = [];
  let used = 0;
  table.rows.forEach((row, rowIndex) => {
    sheet.push(`<row r="${rowIndex + 1}">`);
    for (let column = 0; column < table.columns; column += 1) {
      const field = row[column] ?? "";
      const place = `${columnName(column)}${rowIndex + 1}`;
      if (field === "") {
        // An empty cell is written all the same: it has its lines.
        sheet.push(`<c r="${place}" s="1"/>`);
        continue;
      }
      let number = numbers.get(field);
      if (number === undefined) {
        number = texts.length;
        numbers.set(field, number);
        texts.push(field);
      }
      used += 1;
      sheet.push(`<c r="${place}" s="${LIKE_A_NUMBER.test(field.trim()) ? 2 : 1}" t="s"><v>${number}</v></c>`);
    }
    sheet.push("</row>");
  });

  const columns = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("");
  const setup = `<pageSetup paperSize="${PAPER[settings.paper].code}" orientation="${landscape ? "landscape" : "portrait"}"${fitted ? ' fitToWidth="1" fitToHeight="0"' : ""}/>`;
  const worksheet =
    `${XML}<worksheet xmlns="${MAIN}">${fitted ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : ""}` +
    `<dimension ref="A1:${columnName(table.columns - 1)}${table.rows.length}"/><sheetFormatPr defaultRowHeight="15"/><cols>${columns}</cols>` +
    `<sheetData>${sheet.join("")}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>${setup}</worksheet>`;
  const strings = `${XML}<sst xmlns="${MAIN}" count="${used}" uniqueCount="${texts.length}">${texts.map((text) => `<si><t xml:space="preserve">${escaped(text)}</t></si>`).join("")}</sst>`;

  return storedArchive([
    {
      name: "[Content_Types].xml",
      text:
        `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>',
    },
    { name: "_rels/.rels", text: `${XML}<Relationships xmlns="${RELATIONS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    {
      name: "xl/workbook.xml",
      text: `${XML}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      text:
        `${XML}<Relationships xmlns="${RELATIONS}"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${OFFICE}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${OFFICE}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", text: worksheet },
    { name: "xl/styles.xml", text: STYLES },
    { name: "xl/sharedStrings.xml", text: strings },
  ]);
}
