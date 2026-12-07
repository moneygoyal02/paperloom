/**
 * EPUB to PDF (src/engine/book.ts, markup.ts, book-styles.ts, word.ts).
 *
 * An e-book is read by the worker and written as a Word document, which the Office module sets
 * on pages. What the module makes of the books of the check is compared byte for byte in
 * conformance.test.ts. This file is about what happens before the module: how the markup of a
 * chapter and the style sheets of a book are read, what a book is refused for, what becomes of
 * its headings, lists, tables and pictures in the document, and what the result says.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BOOK_PAPER,
  bookInWords,
  bookSettings,
  decodeBookText,
  fontKindOf,
  leftOutInWords,
  letterNumeral,
  listSign,
  pathInBook,
  pictureFacts,
  readBook,
  romanNumeral,
  writeBook,
  type BookCounts,
  type BookLeftOut,
} from "../../src/engine/book";
import { BookStyles, fontSizeInPoints, lengthInPoints, parseDeclarations } from "../../src/engine/book-styles";
import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import { BOOK_MEMORY, MEMORY_MODELS, OFFICE_MEMORY, bookBytes, bookCapacity, estimatePeakBytes } from "../../src/engine/limits";
import { allElements, childElements, decodeEntities, firstElement, parseMarkup, textOf, type MarkupElement } from "../../src/engine/markup";
import { openArchive } from "../../src/engine/package";
import { BOOK_TOOL, LOCAL_TOOLS, isOfficeTool, usesOfficeModule, type JobFile, type JobResult } from "../../src/engine/protocol";
import { wordParts, xmlText, type WordBlock, type WordDocument, type WordParagraph, type WordTable } from "../../src/engine/word";
import { sniffHead } from "../../src/lib/sniff-content";
import { nodeEngine, sampleFile } from "./node-host";

const MB = 1024 * 1024;
const code = (thrown: unknown): string | undefined => knownFailure(thrown)?.code;

async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return null;
  } catch (thrown) {
    return thrown;
  }
}

const bytesOf = async (file: JobFile): Promise<Uint8Array> => new Uint8Array(await file.blob.arrayBuffer());

/** A book of the check, written as a document with the settings the tool starts with. */
async function written(name: string, options: Record<string, unknown> = {}): Promise<Awaited<ReturnType<typeof writeBook>>> {
  const file = sampleFile(name);
  return writeBook(await readBook(await bytesOf(file), file), file, bookSettings(options));
}

const isParagraph = (block: WordBlock): block is WordParagraph => block.kind === "paragraph";
const isTable = (block: WordBlock): block is WordTable => block.kind === "table";

/** The text of a paragraph: its runs, a line break as a stroke, a picture as a star. */
const said = (paragraph: WordParagraph): string => paragraph.inlines.map((inline) => (inline.kind === "text" ? inline.text : inline.kind === "break" ? "|" : "*")).join("");

/** The paragraph that says this, or begins with it. */
function paragraphOf(document: WordDocument, text: string): WordParagraph {
  const found = document.blocks.filter(isParagraph).find((paragraph) => said(paragraph).startsWith(text));
  assert.ok(found, `no paragraph begins with “${text}”`);
  return found;
}

/** The run of a paragraph that holds this text. */
function runOf(paragraph: WordParagraph, text: string): Extract<WordParagraph["inlines"][number], { kind: "text" }> {
  const found = paragraph.inlines.find((inline) => inline.kind === "text" && inline.text.includes(text));
  assert.ok(found && found.kind === "text", `no run holds “${text}” in “${said(paragraph)}”`);
  return found;
}

/** The text of a PDF, read by the engine's own module that reads pages. */
async function textOfPdf(result: JobResult, host: ReturnType<typeof nodeEngine>["host"], index = 0): Promise<string> {
  const read = await runJob({ tool: "pdf-to-txt", files: [{ blob: result.outputs[index].blob, name: result.outputs[index].name }], options: {}, memoryLimit: 0 }, host);
  return new TextDecoder().decode(await read.outputs[0].blob.arrayBuffer());
}

// --------------------------------------------------------------------------- the markup of a chapter

test("a chapter is read as a browser reads it: what was left open is closed, and nothing makes the reader fail", () => {
  const tags = (node: MarkupElement): string => `${node.tag}(${node.children.map((child) => (typeof child === "string" ? JSON.stringify(child) : tags(child))).join(",")})`;
  // Paragraphs and items that are never closed end where the next one begins.
  assert.equal(tags(parseMarkup("<p>one<p>two<div>three</div>")), '#document(p("one"),p("two"),div("three"))');
  assert.equal(tags(parseMarkup("<ul><li>a<li>b</ul>c")), '#document(ul(li("a"),li("b")),"c")');
  assert.equal(tags(parseMarkup("<table><tr><td>1<td>2<tr><td>3</table>")), '#document(table(tr(td("1"),td("2")),tr(td("3"))))');
  assert.equal(tags(parseMarkup("<dl><dt>a<dd>b<dt>c</dl>")), '#document(dl(dt("a"),dd("b"),dt("c")))');
  // An end tag ends the nearest element of its name and what was opened in it; one that ends nothing is passed over.
  assert.equal(tags(parseMarkup("<div><b><i>x</div>y</span>")), '#document(div(b(i("x"))),"y")');
  // Elements that hold nothing, written either way; any element written as closed.
  assert.equal(tags(parseMarkup('a<br>b<br/>c<hr><img src="x"><a id="n"/>d')), '#document("a",br(),"b",br(),"c",hr(),img(),a(),"d")');
  // Names in capitals and with a prefix; attributes with either quotes, without quotes, without a value.
  const element = childElements(parseMarkup(`<SVG:Image XLink:HREF="a.png" width=10 hidden alt='it&apos;s "x"' alt="second"/>`))[0];
  assert.equal(element.tag, "image");
  assert.deepEqual(element.attributes, { "xlink:href": "a.png", width: "10", hidden: "", alt: 'it\'s "x"' });
  // What is no markup: remarks, instructions, the document type with a part in brackets, text marked as such.
  assert.equal(tags(parseMarkup('<?xml version="1.0"?><!DOCTYPE html [<!ENTITY a "b>">]><!-- <p>no</p> --><p><![CDATA[1 < 2 & 3]]></p>')), '#document(p("1 < 2 & 3"))');
  // A script is dropped, the text of a style is kept as text, whatever stands in it.
  const head = parseMarkup("<head><script>if (a < b) { x = '</p>'; }</script><style>/*<![CDATA[*/ p > b { color: red } /*]]>*/</style></head><p>after</p>");
  assert.equal(firstElement(head, "script")?.children.length, 0);
  assert.match(textOf(firstElement(head, "style") as MarkupElement), /p > b \{ color: red \}/);
  assert.equal(textOf(firstElement(head, "p") as MarkupElement), "after");
  // A sign that begins no tag is a character; text that ends in the middle of a tag is no reason to fail.
  assert.equal(tags(parseMarkup("1 < 2 and <3")), '#document("1 < 2 and <3")');
  for (const broken of ["<p", "<p class=", '<p class="x', "<!--", "<![CDATA[x", "</", "<", "&", "<a href='x'>y</a", ""]) {
    assert.doesNotThrow(() => parseMarkup(broken), broken);
  }
  assert.equal(allElements(parseMarkup("<div><p>a</p><section><p>b</p></section></div>"), "p").length, 2);
});

test("entities are written out by number and by name, and what is none stays as it is written", () => {
  assert.equal(decodeEntities("caf&eacute; &mdash; na&iuml;ve &ldquo;x&rdquo; &hellip; &copy; &euro;"), "café — naïve “x” … © €");
  assert.equal(decodeEntities("&#233;&#x20AC;&#X2122;&lt;&gt;&amp;&quot;&apos;"), "é€™<>&\"'");
  assert.equal(decodeEntities("10&nbsp;km").charCodeAt(2), 0xa0);
  // The numbers old pages use for the characters of Windows.
  assert.equal(decodeEntities("&#150;&#147;x&#148;"), "–“x”");
  // No entity: a name nobody knows, a name without its semicolon, an ampersand alone, a number no character has.
  assert.equal(decodeEntities("&nosuch; AT&T &amp no; R&D &"), "&nosuch; AT&T &amp no; R&D &");
  assert.equal(decodeEntities("&#0;&#xD800;&#x110000;"), "\ufffd\ufffd\ufffd");
  // Every name of HTML 4 is known: the first, the last, and Greek letters in both cases.
  assert.equal(decodeEntities("&quot;&diams;&Omega;&omega;&OElig;&Yuml;"), '"♦Ωωœ\u0178'.replace("œ", "Œ"));
});

// --------------------------------------------------------------------------- the style sheets of a book

test("the style sheets of a book are read for what a page of text needs, and what is not understood is passed over", () => {
  const styles = new BookStyles();
  styles.add(`
    @charset "utf-8";
    @import url("other.css");
    @font-face { font-family: "Own"; src: url(own.otf); }
    /* a remark with a brace { in it */
    p { margin: 0 1em; text-indent: 1.5em; text-align: justify }
    p.first, h1 + p { text-indent: 0 }
    p:first-letter { font-size: 3em }
    a[href] { text-decoration: underline }
    .poem p { text-indent: 0; font-style: italic }
    div.poem > p.last { margin-bottom: 2em !important }
    #only { font-weight: bold }
    * { font-family: serif }
    @media screen and (max-width: 600px) { p { text-align: left } }
    @media print { p.note { font-size: 80% } }
    @media all { p.all { font-variant: small-caps } }
    @page { margin: 1in }
    h2 { page-break-before: always; font: italic bold 14pt/1.2 "Gill Sans", sans-serif }
    ul.plain { list-style: none inside }
    .broken { color: red
  `);
  // Element names, classes, identifiers, alone and inside one another, in lists; the two rules with a pseudo-class or an attribute are no rules.
  assert.equal(styles.size, 11);
  const element = (tag: string, attributes: Record<string, string> = {}): MarkupElement => ({ tag, attributes, children: [] });
  const body = element("body");
  const poem = element("div", { class: "poem" });
  assert.deepEqual(styles.declarationsFor(element("p"), [body]), { "font-family": "serif", "margin-top": "0", "margin-right": "1em", "margin-bottom": "0", "margin-left": "1em", "text-indent": "1.5em", "text-align": "justify" });
  // A later and a more particular rule wins over an earlier and a more general one.
  assert.equal(styles.declarationsFor(element("p", { class: "first" }), [body])["text-indent"], "0");
  assert.deepEqual([styles.declarationsFor(element("p"), [body, poem])["text-indent"], styles.declarationsFor(element("p"), [body, poem])["font-style"]], ["0", "italic"]);
  // "Directly inside" is not "somewhere inside"; "!important" is taken off.
  assert.equal(styles.declarationsFor(element("p", { class: "last" }), [body, poem])["margin-bottom"], "2em");
  assert.equal(styles.declarationsFor(element("p", { class: "last" }), [body, poem, element("section")])["margin-bottom"], "0");
  assert.equal(styles.declarationsFor(element("span", { id: "only" }), [body])["font-weight"], "bold");
  // Rules for paper and for every medium count, rules for a kind of screen do not.
  assert.equal(styles.declarationsFor(element("p", { class: "note" }), [body])["font-size"], "80%");
  assert.equal(styles.declarationsFor(element("p", { class: "all" }), [body])["font-variant"], "small-caps");
  assert.equal(styles.declarationsFor(element("p"), [body])["text-align"], "justify");
  // Short forms are written out.
  assert.deepEqual(styles.declarationsFor(element("h2"), [body]), { "font-family": '"Gill Sans", sans-serif', "break-before": "page", "font-style": "italic", "font-weight": "bold", "font-size": "14pt" });
  assert.equal(styles.declarationsFor(element("ul", { class: "plain" }), [body])["list-style-type"], "none inside");
  // A rule that is never closed is read to the end of the sheet.
  assert.equal(styles.declarationsFor(element("p", { class: "broken" }), [body]).color, "red");

  assert.deepEqual(parseDeclarations("margin: 1em 2em 3em; padding: 4px; text-decoration-line: underline; page-break-after: avoid; : nothing; color"), {
    "margin-top": "1em", "margin-right": "2em", "margin-bottom": "3em", "margin-left": "2em",
    "padding-top": "4px", "padding-right": "4px", "padding-bottom": "4px", "padding-left": "4px",
    "text-decoration": "underline", "break-after": "auto",
  });
  assert.deepEqual(parseDeclarations('background: url("a;b.png"); font-family: "A; B", serif'), { background: 'url("a;b.png")', "font-family": '"A; B", serif' });
  // Nothing in a style sheet makes the reader fail.
  for (const broken of ["{", "}", "p {", "p { color: red", "@media print {", "@media print { p {", "/* never closed", 'p { content: "}" }', "p { background: url(x }"]) {
    assert.doesNotThrow(() => new BookStyles().add(broken), broken);
  }
});

test("lengths and sizes of text in points: a pixel is the sixteenth of the book's ordinary text", () => {
  const near = (value: number | null, expected: number): void => assert.ok(value !== null && Math.abs(value - expected) < 0.001, `${value} is not ${expected}`);
  // em is the size of the text it stands in, rem the size of ordinary text; a percentage needs something to be a share of.
  near(lengthInPoints("1.5em", 20, 11), 30);
  near(lengthInPoints("2rem", 20, 11), 22);
  near(lengthInPoints("50%", 20, 11, 300), 150);
  assert.equal(lengthInPoints("50%", 20, 11), null);
  // A book that sets its text to 16 pixels or 12 points gets the size that was chosen.
  near(lengthInPoints("16px", 11, 11), 11);
  near(lengthInPoints("12pt", 11, 11), 11);
  near(lengthInPoints("1in", 12, 12), 72);
  near(lengthInPoints("-2em", 10, 12), -20);
  near(lengthInPoints("0", 10, 12), 0);
  for (const none of ["auto", "5", "1.5 em", "thick", "", undefined]) {
    assert.equal(lengthInPoints(none, 10, 12), null, String(none));
  }
  near(fontSizeInPoints("120%", 10, 11), 12);
  near(fontSizeInPoints("0.9em", 10, 11), 9);
  near(fontSizeInPoints("smaller", 12, 11), 10);
  near(fontSizeInPoints("larger", 10, 11), 12);
  near(fontSizeInPoints("medium", 30, 11), 11);
  near(fontSizeInPoints("x-large", 30, 11), 16.5);
  assert.equal(fontSizeInPoints("0", 10, 11), null);
  assert.equal(fontSizeInPoints("inherit", 10, 11), null);
  // Which of the three kinds of font a list of names asks for: the first that is known.
  assert.deepEqual(['"Own Font", Georgia, serif', "Helvetica, Arial", "'Courier New', monospace", '"Own Font"', "fantasy, sans-serif"].map(fontKindOf), ["serif", "sans", "mono", null, "sans"]);
});

// --------------------------------------------------------------------------- what a book is

test("a book is opened: its title, its author, its language, and its chapters in the order they are read", async () => {
  const sampler = sampleFile("book-sampler.epub");
  const book = await readBook(await bytesOf(sampler), sampler);
  assert.deepEqual([book.title, book.author, book.language], ["A Sampler of Pages", "Paperloom Samples", "en"]);
  assert.deepEqual(book.chapters, ["cover", "ch1", "ch2", "ch3", "ch4", "ch5", "nav"].map((name) => `OEBPS/text/${name}.xhtml`));
  assert.equal(book.otherParts, 0);

  // The older format: a chapter whose name is written as an address, one in two bytes a letter, one named
  // in other capitals than its file has, and one outside the reading order, which is read in its place.
  const older = sampleFile("book-older.epub");
  const second = await readBook(await bytesOf(older), older);
  assert.deepEqual([second.title, second.author, second.language], ["Three Chapters", "A. N. Other", "en-GB"]);
  assert.deepEqual(second.chapters, ["Text/Chapter 1.xhtml", "Text/Chapter2.xhtml", "Text/Chapter3.xhtml", "Text/Notes.xhtml"]);
  assert.equal(second.nameOf("text/chapter3.XHTML"), "Text/Chapter3.xhtml");
  assert.equal(second.nameOf("Text/Chapter4.xhtml"), null);
});

test("where a reference leads inside a book, and what the bytes of a file say", () => {
  assert.equal(pathInBook("OEBPS/text/", "../images/a%20b.png#top"), "OEBPS/images/a b.png");
  assert.equal(pathInBook("OEBPS/text/", "./ch2.xhtml?x=1"), "OEBPS/text/ch2.xhtml");
  assert.equal(pathInBook("OEBPS/text/", "/cover.jpg"), "cover.jpg");
  assert.equal(pathInBook("", "../../up.png"), "up.png");
  assert.equal(pathInBook("a/", "100%.png"), "a/100%.png");
  // What leads out of the book, and a place in the same file, lead to no file of it.
  for (const outside of ["https://example.org/a.png", "data:image/png;base64,AAAA", "mailto:a@example.org", "//example.org/a.png", "#note", "", "  "]) {
    assert.equal(pathInBook("a/", outside), null, outside);
  }

  const bytes = (text: string, encoding: BufferEncoding = "utf8"): Uint8Array => Uint8Array.from(Buffer.from(text, encoding));
  assert.equal(decodeBookText(bytes("<p>Zürich</p>")), "<p>Zürich</p>");
  assert.equal(decodeBookText(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes("<p>Zürich</p>")])), "<p>Zürich</p>");
  assert.equal(decodeBookText(Uint8Array.from([0xff, 0xfe, ...bytes("<p>Zürich</p>", "utf16le")])), "<p>Zürich</p>");
  assert.equal(decodeBookText(Uint8Array.from([0xfe, 0xff, ...Buffer.from("<p>Zürich</p>", "utf16le").swap16()])), "<p>Zürich</p>");
  assert.equal(decodeBookText(bytes('<?xml version="1.0" encoding="iso-8859-1"?><p>Z\xfcrich</p>', "latin1")), '<?xml version="1.0" encoding="iso-8859-1"?><p>Zürich</p>');
  // A name no decoder knows: the usual one decides.
  assert.equal(decodeBookText(bytes('<?xml version="1.0" encoding="klingon"?><p>Zürich</p>')), '<?xml version="1.0" encoding="klingon"?><p>Zürich</p>');
  assert.equal(decodeBookText(new Uint8Array(0)), "");
});

test("what is no book, a damaged book and a protected one are each refused with their reason, before anything is fetched", async () => {
  const fresh = nodeEngine();
  const refused = async (name: string, options: Record<string, unknown> = {}): Promise<{ code?: string; message: string; detail: Record<string, unknown> }> => {
    const thrown = await failure(runJob({ tool: "epub-to-pdf", files: [sampleFile(name)], options, memoryLimit: 0 }, fresh.host));
    const known = knownFailure(thrown);
    assert.ok(known, `${name} was not refused`);
    return known;
  };
  const protectedBook = await refused("book-protected.epub");
  assert.equal(protectedBook.code, "UNSUPPORTED_FILE");
  assert.equal(protectedBook.message, "“book-protected.epub” is protected against copying (DRM): its chapters are encrypted, and only the program of the shop it came from can read them. It cannot be converted.");
  const damaged = await refused("book-damaged.epub");
  assert.deepEqual([damaged.code, damaged.detail.part], ["CORRUPT_FILE", "OEBPS/c1.xhtml"]);
  assert.equal(damaged.message, "“book-damaged.epub” is a damaged e-book: a part of it (OEBPS/c1.xhtml) cannot be read. Nothing was converted. If you have another copy of the book, use that.");
  const gone = await refused("book-chapter-gone.epub");
  assert.deepEqual([gone.code, gone.detail.part], ["CORRUPT_FILE", "OEBPS/c2.xhtml"]);
  const empty = await refused("book-empty.epub");
  assert.deepEqual([empty.code, empty.message], ["EMPTY_FILE", "“book-empty.epub” has no text and no pictures that could be put on a page."]);
  for (const name of ["book-without-list.epub", "word-tables.docx", "renamed-text.pdf", "report.pdf"]) {
    const answer = await refused(name);
    assert.deepEqual([answer.code, answer.message], ["CORRUPT_FILE", `“${name}” is not a readable EPUB file. It may be damaged, or be another kind of file than its name says.`], name);
  }
  // The question the page asks when a book is chosen gets the same answers.
  for (const [name, expected] of [["book-protected.epub", "UNSUPPORTED_FILE"], ["book-damaged.epub", "CORRUPT_FILE"], ["book-empty.epub", "EMPTY_FILE"], ["report.pdf", "CORRUPT_FILE"]] as const) {
    assert.equal(code(await failure(runJob({ tool: "describe-document", files: [sampleFile(name)], options: { tool: "epub-to-pdf" }, memoryLimit: 0 }, fresh.host))), expected, name);
  }
  // Settings that are none.
  for (const options of [{ pageSize: "a7" }, { pageSize: 5 }, { orientation: "sideways" }, { fontSize: 5 }, { fontSize: 31 }, { fontSize: "large" }, { margin: -1 }, { margin: 51 }]) {
    assert.equal((await refused("book-older.epub", options)).code, "INVALID_OPTIONS", JSON.stringify(options));
  }
  assert.equal(code(await failure(runJob({ tool: "epub-to-pdf", files: [], options: {}, memoryLimit: 0 }, fresh.host))), "INVALID_OPTIONS");
  // Nothing was fetched for any of this: no module of the engine, and nothing of the Office module.
  assert.deepEqual(fresh.loaded, []);
});

test("the page lets a file through as an e-book by its first bytes: an archive, and nothing that is no archive", async () => {
  const head = async (name: string): Promise<Uint8Array> => (await bytesOf(sampleFile(name))).subarray(0, 4096);
  for (const name of ["book-sampler.epub", "book-older.epub", "book-protected.epub", "book-damaged.epub"]) {
    assert.equal(sniffHead(await head(name), ["epub"]), "epub", name);
  }
  // An archive that is no book is let through as well: the engine looks into it, and says what it is not.
  assert.equal(sniffHead(await head("word-tables.docx"), ["epub"]), "epub");
  // What is no archive is turned away at once, whatever its name says.
  for (const name of ["report.pdf", "renamed-text.pdf", "logo.png", "notes.txt"]) {
    assert.equal(sniffHead(await head(name), ["epub"]), null, name);
  }
  // And a book is nothing another tool takes for its kind of file.
  assert.equal(sniffHead(await head("book-sampler.epub"), ["pdf"]), null);
  assert.equal(sniffHead(await head("book-sampler.epub"), ["image", "text", "html"]), null);
});

test("the settings of a task: the paper, turned or not, the size of the letters and the margins", () => {
  assert.deepEqual(bookSettings({}), { width: 419.53, height: 595.28, margin: (15 * 72) / 25.4, fontSize: 11 });
  assert.deepEqual(bookSettings({ pageSize: "a4", orientation: "landscape", fontSize: 14, margin: 0 }), { width: 841.89, height: 595.28, margin: 0, fontSize: 14 });
  assert.deepEqual(bookSettings({ pageSize: "letter", fontSize: "9.5", margin: "25.4" }), { width: 612, height: 792, margin: 72, fontSize: 9.5 });
  assert.deepEqual(Object.keys(BOOK_PAPER).sort(), ["a3", "a4", "a5", "legal", "letter"]);
  // The widest margin on the smallest paper, turned: the text still has 48 mm of the page.
  const narrowest = bookSettings({ pageSize: "a5", orientation: "landscape", margin: 50 });
  assert.ok(narrowest.height - 2 * narrowest.margin > 130 && narrowest.width - 2 * narrowest.margin > 300);
  // What the form of the tool can send is what is understood here.
  assert.ok((LOCAL_TOOLS as readonly string[]).includes(BOOK_TOOL));
  assert.ok(usesOfficeModule(BOOK_TOOL) && !isOfficeTool(BOOK_TOOL) && usesOfficeModule("word-to-pdf") && !usesOfficeModule("merge-pdf"));
});

// --------------------------------------------------------------------------- a book as a document

test("the chapters of a book become paragraphs: headings by their rank, emphasis by element and by style sheet, each chapter on a new page", async () => {
  const { document, counts, leftOut, wideText } = await written("book-sampler.epub");
  assert.deepEqual([document.title, document.author, document.language, document.fontSize], ["A Sampler of Pages", "Paperloom Samples", "en", 11]);
  assert.deepEqual(document.page, { width: 419.53, height: 595.28, margin: (15 * 72) / 25.4 });
  assert.equal(wideText, false);
  // Most of its paragraphs are not set to both edges (lists, headings, verse): words are not divided.
  assert.equal(document.hyphenate, false);

  // Headings: by their rank, with a line break inside, centred and of ordinary weight as the sheet says.
  const headings = document.blocks.filter(isParagraph).filter((paragraph) => paragraph.heading > 0);
  assert.deepEqual(
    headings.map((paragraph) => [paragraph.heading, said(paragraph)]),
    [
      [1, "Chapter One|Plain Text"],
      [2, "A section"],
      [3, "A subsection"],
      [1, "Chapter Two|Lists and Tables"],
      [1, "Chapter Three|Lines That Stay"],
      [1, "Chapter Four|Pictures"],
      [1, "Chapter Five|What the Style Sheets Say"],
      [2, "On a new page"],
      [1, "Contents"],
    ],
  );
  assert.equal(counts.headings, 9);
  const chapterOne = headings[0];
  assert.deepEqual([chapterOne.align, chapterOne.keepNext, chapterOne.pageBreakBefore, runOf(chapterOne, "Chapter One").bold], ["center", true, true, false]);
  assert.ok(Math.abs(runOf(chapterOne, "Chapter One").size - 11 * 1.6) < 0.01);
  assert.equal(runOf(headings[1], "A section").bold, true);
  assert.deepEqual([runOf(headings[2], "A subsection").italic, runOf(headings[2], "A subsection").bold], [true, false]);
  // Every chapter begins on a new page - the first thing of the book does not.
  assert.deepEqual(document.blocks.filter(isParagraph).filter((paragraph) => paragraph.pageBreakBefore).map((paragraph) => said(paragraph).slice(0, 13)), [
    "Chapter One|P", "Chapter Two|L", "Chapter Three", "Chapter Four|", "Chapter Five|", "On a new page", "Contents",
  ]);
  assert.equal(counts.chapters, 7);

  // The first paragraph begins at the margin, the next is moved in; both run to both edges.
  const first = paragraphOf(document, "The first paragraph of a chapter");
  assert.deepEqual([first.align, first.firstLine, first.indentLeft, first.spaceBefore > 0], ["both", 0, 0, true]);
  const second = paragraphOf(document, "A sentence can hold");
  assert.deepEqual([second.align, second.firstLine, second.spaceBefore], ["both", 16.5, 0]);
  assert.equal(runOf(second, "emphasis").italic, true);
  assert.equal(runOf(second, "strong words").bold, true);
  assert.equal(runOf(second, "Small Capitals").smallCaps, true);
  assert.deepEqual([runOf(second, "2").vertical, runOf(second, "2").size], ["super", 11]);
  assert.equal(second.inlines.filter((inline) => inline.kind === "text" && inline.vertical === "sub").length, 1);
  assert.ok(runOf(second, "small print").size < 10);
  // A link to the web is one, and is underlined; a link inside the book is text.
  assert.deepEqual([runOf(second, "link to the web").link, runOf(second, "link to the web").underline], ["https://example.org/garden", true]);
  assert.deepEqual([runOf(second, "link to another chapter").link, runOf(second, "link to another chapter").underline], [null, false]);
  assert.deepEqual([counts.links, leftOut.innerLinks], [1, 8]);
  // Entities, a line break, a rule, a quotation moved in from both sides, quotation marks around <q>.
  assert.match(said(paragraphOf(document, "Some characters")), /café — naïve, “quoted”, €5, a trade mark™, a space that does not break: 10\u00a0km, AT&T, and 3 < 4\./);
  assert.equal(said(paragraphOf(document, "A line can be")), "A line can be|broken in two.");
  const rule = paragraphOf(document, "*\u00a0\u00a0\u00a0*");
  assert.deepEqual([rule.align, rule.firstLine], ["center", 0]);
  const quoted = paragraphOf(document, "What you plant");
  assert.ok(quoted.indentLeft > 20 && quoted.indentRight > 20 && quoted.firstLine === 0);
  assert.equal(paragraphOf(document, "— the gardener").align, "right");
  assert.equal(said(paragraphOf(document, "She said")), "She said “plant it in spring” and went on digging.");
  // A rule of the sheet that is for paper only holds; one for a narrow screen does not.
  assert.equal(runOf(paragraphOf(document, "And subsections"), "on paper only").italic, true);
  assert.ok(document.blocks.filter(isParagraph).every((paragraph) => paragraph.inlines.every((inline) => inline.kind !== "text" || inline.size < 28)));
});

test("lists keep their signs and their numbers, tables their rows and the cells that reach over several", async () => {
  const { document, counts } = await written("book-sampler.epub");
  const texts = document.blocks.filter(isParagraph).map(said);
  const from = texts.indexOf("What a gardener needs:");
  assert.deepEqual(texts.slice(from + 1, from + 22), [
    "\u2022\tA spade",
    "\u2022\tA rake",
    "\u2013\tone with a long handle",
    "\u2013\tone with a short handle",
    "\u2022\tTwine",
    "An item can have a second paragraph, which stands under the first without a sign of its own.",
    "The steps, from the third on:",
    "3.\tDig the bed.",
    "4.\tSow the seed:",
    "a.\tthe peas in rows,",
    "b.\tthe beans in a ring.",
    "5.\tWater it.",
    "I.\tSpring",
    "II.\tSummer",
    "III.\tAutumn",
    "IV.\tWinter",
    "An item without a sign",
    "and another one.",
    "Loam",
    "Soil of sand, silt and clay.",
    "Mulch",
  ]);
  // The sign stands out to the left of its item; an item inside an item stands further in; a list inside a list has no space above it.
  const spade = paragraphOf(document, "\u2022\tA spade");
  const handle = paragraphOf(document, "\u2013\tone with a long handle");
  assert.ok(spade.firstLine < 0 && spade.indentLeft >= -spade.firstLine && spade.spaceBefore > 0);
  assert.ok(handle.indentLeft > spade.indentLeft && handle.spaceBefore === 0);
  assert.deepEqual([paragraphOf(document, "An item can have").indentLeft, paragraphOf(document, "5.\tWater it.").indentLeft], [spade.indentLeft, paragraphOf(document, "3.\tDig").indentLeft]);
  // The widest sign of a list decides how far all its items stand in.
  assert.ok(paragraphOf(document, "I.\tSpring").firstLine === paragraphOf(document, "III.\tAutumn").firstLine);
  assert.equal(paragraphOf(document, "Soil of sand").indentLeft > 0, true);

  const tables = document.blocks.filter(isTable);
  assert.deepEqual([tables.length, counts.tables, counts.cells], [2, 2, 17]);
  const [lined, plain] = tables;
  const shape = (table: WordTable): string[] => table.rows.map((row) => row.map((cell) => `${cell.blocks.map(said).join("/")}${cell.span > 1 ? `[${cell.span}]` : ""}${cell.merge === "none" ? "" : `(${cell.merge})`}`).join(" | "));
  assert.deepEqual(shape(lined), [
    "Plant | Sow | Harvest",
    "Peas | March | June",
    "Beans(start) | May | August",
    "(continue) | and again in July, for the autumn[2]",
    "Kale | June | November to February",
  ]);
  assert.deepEqual([lined.lines, lined.headerRows, lined.widths.length], [true, 1, 3]);
  assert.ok(Math.abs(lined.widths.reduce((sum, width) => sum + width, 0) - (419.53 - 2 * ((15 * 72) / 25.4))) < 0.01);
  assert.ok(lined.rows[0].every((cell) => cell.blocks[0].align === "center" && cell.blocks[0].inlines.every((inline) => inline.kind === "text" && inline.bold)));
  assert.deepEqual(shape(plain), ["A table without lines | has a second cell", "and a second row | like this one."]);
  assert.deepEqual([plain.lines, plain.headerRows], [false, 0]);
  // The caption of a table is a line above it.
  assert.equal(paragraphOf(document, "When to sow").align, "center");

  assert.deepEqual([romanNumeral(1), romanNumeral(4), romanNumeral(1994), romanNumeral(3999), romanNumeral(4000), romanNumeral(0)], ["i", "iv", "mcmxciv", "mmmcmxcix", "4000", "0"]);
  assert.deepEqual([letterNumeral(1), letterNumeral(26), letterNumeral(27), letterNumeral(703), letterNumeral(0)], ["a", "z", "aa", "aaa", "0"]);
  assert.deepEqual([listSign("bullet", 1, 0), listSign("bullet", 1, 1), listSign("decimal", 12, 0), listSign("upperLetter", 28, 0), listSign("lowerRoman", 9, 3)], ["\u2022", "\u2013", "12.", "AB.", "ix."]);
});

test("verse keeps its lines and the spaces they begin with; what a style sheet hides is not there", async () => {
  const { document } = await written("book-sampler.epub");
  const verse = paragraphOf(document, "\u00a0\u00a0\u00a0\u00a0Row on row");
  assert.equal(said(verse).split("|").length, 4);
  assert.deepEqual(said(verse).split("|").slice(0, 3), ["\u00a0\u00a0\u00a0\u00a0Row on row", "\u00a0\u00a0the beans climb up,", "\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0and up,"]);
  // Typewriter letters, a little smaller than the text; not stretched to the right edge, though the book's paragraphs are.
  assert.deepEqual([runOf(verse, "Row on row").font, verse.align, verse.firstLine], ["mono", "left", 0]);
  assert.ok(Math.abs(runOf(verse, "Row on row").size - 11 * 0.85) < 0.01);
  // Lines that are elements of their own, and lines a style keeps.
  const texts = document.blocks.filter(isParagraph).map(said);
  const poem = texts.indexOf("The spade is in the shed,");
  assert.deepEqual(texts.slice(poem, poem + 3), ["The spade is in the shed,", "the seed is in the bed,", "the rain is overhead."]);
  assert.ok(paragraphOf(document, "the seed is in the bed,").indentLeft > paragraphOf(document, "The spade is in the shed,").indentLeft);
  assert.equal(said(paragraphOf(document, "12 Orchard Lane")), "12 Orchard Lane|Appleby|AB1 2CD");
  assert.deepEqual([runOf(paragraphOf(document, "Type "), "sow --rows 3").font, runOf(paragraphOf(document, "Type "), "Enter").font, runOf(paragraphOf(document, "Type "), "Type").font], ["mono", "mono", "serif"]);

  // What the style sheets say of how text is set.
  assert.deepEqual(["Centred.", "To the right.", "To the left, with"].map((text) => paragraphOf(document, text).align), ["center", "right", "left"]);
  assert.equal(said(paragraphOf(document, "WRITTEN IN SMALL LETTERS")), "WRITTEN IN SMALL LETTERS, SHOWN IN CAPITALS.");
  const sizes = paragraphOf(document, "Large");
  assert.deepEqual([runOf(sizes, "Large").size, runOf(sizes, "one and a half").size, runOf(sizes, "italic by a class").italic, runOf(sizes, "bold by a class").bold], [16.5, 16.5, true, true]);
  assert.ok(runOf(sizes, "tiny").size < 9);
  assert.deepEqual([runOf(sizes, "underlined").underline, runOf(sizes, "struck out").strike, runOf(sizes, "monospaced").font, runOf(sizes, "sans serif").font], [true, true, "mono", "sans"]);
  const hanging = paragraphOf(document, "A paragraph whose first line stands out");
  assert.deepEqual([hanging.firstLine, hanging.indentLeft], [-22, 22]);
  assert.equal(paragraphOf(document, "Moved in from the left").indentLeft, 33);
  // Not shown: what is hidden, and the mark of a page of the printed book.
  const all = texts.join("\n");
  assert.ok(!all.includes("is not shown") && !all.includes("Nor is this one"));
  assert.equal(said(paragraphOf(document, "Text after the mark")), "Text after the mark of a printed page.");
});

test("pictures in the formats the converter reads are placed, each stored once; of the others the book's own words stand in", async () => {
  const { document, counts, leftOut } = await written("book-sampler.epub");
  assert.deepEqual(document.media.map((media) => media.extension), ["jpeg", "png", "gif", "jpeg"]);
  assert.deepEqual([counts.pictures, counts.picturePixels, counts.pictureBytes], [4, 600 * 800 + 300 * 200 + 24 * 24 + 400 * 300, 600 * 800 * 3 + 300 * 200 * 3 + 24 * 24 * 4 + 400 * 300]);
  // What the estimate of a conversion counts besides: what the pictures take packed, and the largest of them unpacked.
  assert.equal(counts.pictureFileBytes, document.media.reduce((sum, media) => sum + media.data.length, 0));
  assert.equal(counts.largestPictureBytes, 600 * 800 * 3);
  const pictures = document.blocks.filter(isParagraph).flatMap((paragraph) => paragraph.inlines.filter((inline) => inline.kind === "picture").map((inline) => ({ ...(inline as Extract<typeof inline, { kind: "picture" }>), align: paragraph.align })));
  const room = 419.53 - 2 * ((15 * 72) / 25.4);
  const height = 595.28 - 2 * ((15 * 72) / 25.4);
  const near = (value: number, expected: number): boolean => Math.abs(value - expected) < 0.01;
  // The cover: a drawing around a picture is that picture, as large as the page lets it be and in its middle.
  assert.ok(near(pictures[0].width, room) && near(pictures[0].height, (room * 800) / 600) && pictures[0].height < height && pictures[0].align === "center");
  // A picture as large as it is: a pixel three quarters of a point. One in a line, as large as the book says: twelve
  // pixels, which are three quarters of the height of the book's letters - and so of the letters here, of eleven
  // points. One at half the width of the line.
  assert.deepEqual([pictures[1].width, pictures[1].height, pictures[1].alt, pictures[1].align], [225, 150, "A plate in colour", "center"]);
  assert.deepEqual([pictures[2].width, pictures[2].height, pictures[2].alt], [8.25, 8.25, "a mark"]);
  assert.ok(near(pictures[3].width, room / 2) && near(pictures[3].height, (room / 2) * 0.75));
  assert.equal(said(paragraphOf(document, "A small mark")), "A small mark * can stand in a line of text.");
  // What cannot be shown: the words the book has for it; what cannot be said either is counted.
  const texts = document.blocks.filter(isParagraph).map(said);
  for (const words of ["[A photograph in a format that is not read]", "[A picture the book does not hold]", "[A diagram]"]) {
    assert.ok(texts.includes(words), words);
  }
  assert.equal(said(paragraphOf(document, "A formula:")), "A formula: a+b=c in a line.");
  assert.deepEqual(leftOut, { pictures: 2, missing: 1, drawings: 1, formulas: 1, media: 1, innerLinks: 8, otherParts: 0 });

  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0x2c, 0, 0, 0, 0xc8, 8, 6, 0, 0, 0]);
  assert.deepEqual(pictureFacts(png), { extension: "png", width: 300, height: 200, channels: 4 });
  assert.deepEqual(pictureFacts(Uint8Array.from([...png.subarray(0, 25), 0, 0, 0, 0])), { extension: "png", width: 300, height: 200, channels: 1 });
  assert.deepEqual(pictureFacts(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 24, 0, 16, 0, 0, 0])), { extension: "gif", width: 24, height: 16, channels: 4 });
  const jpeg = (parts: number): Uint8Array => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 100, 0, 150, parts, 0, 0]);
  assert.deepEqual([pictureFacts(jpeg(1)), pictureFacts(jpeg(3))], [{ extension: "jpeg", width: 150, height: 100, channels: 1 }, { extension: "jpeg", width: 150, height: 100, channels: 3 }]);
  // No picture the converter reads: another format, a picture without a size, something that is no picture.
  for (const other of [Buffer.from("RIFF\0\0\0\0WEBPVP8 "), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), new Uint8Array(0)]) {
    assert.equal(pictureFacts(Uint8Array.from(other)), null);
  }
});

test("a book in the older format, one without headings, one in East Asian scripts", async () => {
  const older = await written("book-older.epub");
  const texts = older.document.blocks.filter(isParagraph).map(said);
  assert.deepEqual(texts, [
    "I. The Well",
    "The well stood at the café by the road\u00a0— nobody knew who had dug it…",
    "A paragraph the chapter styles itself.",
    "II. The Road",
    "This chapter is stored in two bytes a letter: Zürich, Łódź, Λόγος.",
    "III. The Gate",
    "The book names this chapter in other capitals than its file has.",
    "See the note.",
    "Notes",
    "A note that stands outside the reading order.",
  ]);
  // The styles a chapter writes into itself.
  assert.deepEqual([paragraphOf(older.document, "I. The Well").align, runOf(paragraphOf(older.document, "A paragraph the chapter"), "A paragraph").italic, paragraphOf(older.document, "A paragraph the chapter").indentLeft], ["center", true, 22]);
  assert.deepEqual([older.counts.headings, older.counts.chapters, older.leftOut.innerLinks], [4, 4, 1]);

  const unmarked = await written("book-unmarked.epub");
  assert.equal(unmarked.counts.headings, 0);
  assert.deepEqual(leftOutInWords(unmarked.leftOut, unmarked.counts), ["This book marks none of its text as a heading, so the PDF has no bookmarks."]);

  // A line end between two characters of Chinese or Japanese is no space; between Latin words it is one. Reading aids are left out.
  const eastern = await written("book-east-asian.epub");
  assert.equal(eastern.wideText, true);
  assert.equal(eastern.document.language, "ja");
  const lines = eastern.document.blocks.filter(isParagraph).map(said);
  assert.deepEqual(lines, ["第一章\u3000庭", "庭には二羽の鶏がいる。春になると花が咲く。漢字には読みが付く。", "Latin words stand between: garden, 庭, jardin.", "第二章\u3000花园", "花园里有两只鸡。春天来了，花开了。这是一本关于花园的书。"]);
});

test("what the result says of a book, in whole sentences", () => {
  const counts: BookCounts = { chapters: 12, paragraphs: 900, headings: 14, pictures: 3, picturePixels: 2_400_000, pictureBytes: 7_200_000, pictureFileBytes: 600_000, largestPictureBytes: 3_600_000, tables: 1, cells: 9, characters: 160_000, links: 2 };
  const nothing: BookLeftOut = { pictures: 0, missing: 0, drawings: 0, formulas: 0, media: 0, innerLinks: 0, otherParts: 0 };
  assert.deepEqual(leftOutInWords(nothing, counts), ["The bookmarks of the PDF are the 14 headings of the book."]);
  assert.deepEqual(leftOutInWords(nothing, { ...counts, headings: 1 }), ["The PDF has one bookmark: the one heading of the book."]);
  assert.deepEqual(leftOutInWords({ pictures: 1, missing: 1, drawings: 1, formulas: 1, media: 1, innerLinks: 1, otherParts: 1 }, counts).slice(1), [
    "One link inside the book - to a note, to a chapter - is text in the PDF, not a link. Links to the web work.",
    "Not shown: one picture in a format the converter does not read (WebP, SVG and others). Where the book says what such a picture shows, those words stand in its place.",
    "One picture the book names is not in its file.",
    "Not drawn: one drawing written into the text (SVG).",
    "One formula is written as plain text, without the layout of a formula.",
    "Left out: one film, sound or embedded page.",
    "Left out: one part of the book that is no text - a drawing as a page of its own.",
  ]);
  assert.deepEqual(leftOutInWords({ pictures: 2, missing: 3, drawings: 4, formulas: 5, media: 6, innerLinks: 1234, otherParts: 2 }, counts).slice(1), [
    "1,234 links inside the book - to a note, to a chapter - are text in the PDF, not links. Links to the web work.",
    "Not shown: 2 pictures in a format the converter does not read (WebP, SVG and others). Where the book says what such a picture shows, those words stand in its place.",
    "3 pictures the book names are not in its file.",
    "Not drawn: 4 drawings written into the text (SVG).",
    "5 formulas are written as plain text, without the layout of a formula.",
    "Left out: 6 films, sounds or embedded pages.",
    "Left out: 2 parts of the book that are no text - a drawing as a page of its own.",
  ]);
  assert.equal(bookInWords(counts), "12 chapters, 3 pictures of 2 megapixels, one table");
  assert.equal(bookInWords({ ...counts, chapters: 1, pictures: 1, picturePixels: 400_000, tables: 0 }), "one chapter, one picture");
  assert.equal(bookInWords({ ...counts, pictures: 0, tables: 0 }), "12 chapters");
});

// --------------------------------------------------------------------------- the document that is handed over

/** Every tag that is opened is closed, in order. (Not a parser of XML: the parts are written by this project, in one known way.) */
function assertWellFormed(name: string, xml: string): void {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<'), `${name} does not begin like a part`);
  const open: string[] = [];
  const tags = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  let rest = xml.slice(xml.indexOf("?>") + 2);
  let last = 0;
  for (let match = tags.exec(rest); match; match = tags.exec(rest)) {
    const between = rest.slice(last, match.index);
    assert.ok(!between.includes("<") && !between.includes(">"), `${name}: something that is no tag stands at “${between.slice(0, 40)}”`);
    last = match.index + match[0].length;
    const [, closing, tag, , empty] = match;
    if (closing) {
      assert.equal(open.pop(), tag, `${name}: </${tag}> closes what was not opened`);
    } else if (!empty) {
      open.push(tag);
    }
  }
  rest = rest.slice(last);
  assert.equal(rest.trim(), "", `${name}: text after the last tag`);
  assert.deepEqual(open, [], `${name}: tags left open`);
}

test("the document a book is written as: the parts Word expects, each well formed, every picture and every link named once", async () => {
  const { document } = await written("book-sampler.epub");
  const { parts, textBytes } = wordParts(document);
  assert.deepEqual(parts.map((part) => part.name), [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/document.xml",
    "word/_rels/document.xml.rels",
    "word/styles.xml",
    "word/settings.xml",
    "docProps/core.xml",
    "word/media/image1.jpeg",
    "word/media/image2.png",
    "word/media/image3.gif",
    "word/media/image4.jpeg",
  ]);
  const text = (name: string): string => new TextDecoder().decode(parts.find((part) => part.name === name)?.data as Uint8Array);
  for (const part of parts.filter((candidate) => /\.(xml|rels)$/.test(candidate.name))) {
    assertWellFormed(part.name, text(part.name));
  }
  const main = text("word/document.xml");
  assert.equal(textBytes, Buffer.byteLength(main));
  // The page: A5 with margins of 15 millimetres, in twentieths of a point.
  assert.match(main, /<w:sectPr><w:pgSz w:w="8391" w:h="11906"\/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850" w:header="0" w:footer="0" w:gutter="0"\/><\/w:sectPr><\/w:body><\/w:document>$/);
  // Headings are paragraphs in the six styles that have an outline level - what the bookmarks of the PDF are made from.
  assert.equal((main.match(/<w:pStyle w:val="Heading1"\/>/g) ?? []).length, 6);
  const styles = text("word/styles.xml");
  for (let rank = 1; rank <= 6; rank += 1) {
    assert.ok(styles.includes(`<w:style w:type="paragraph" w:styleId="Heading${rank}">`) && styles.includes(`<w:outlineLvl w:val="${rank - 1}"/>`), `Heading${rank}`);
  }
  assert.match(styles, /<w:rFonts w:ascii="Liberation Serif"[^>]*\/><w:sz w:val="22"\/><w:szCs w:val="22"\/><w:lang w:val="en" /);
  // The sign of a list item is text with a tab after it, in a paragraph whose first line stands out.
  assert.match(main, /<w:ind w:left="\d+" w:right="0" w:hanging="\d+"\/><\/w:pPr><w:r><w:t xml:space="preserve">3\.<\/w:t><w:tab\/><w:t xml:space="preserve">Dig the bed\.<\/w:t><\/w:r>/);
  assert.ok(!main.includes("<w:numPr>") && !parts.some((part) => part.name === "word/numbering.xml"));
  // Every picture that is placed names a picture of the document, and every picture is named.
  const relations = text("word/_rels/document.xml.rels");
  const placed = [...main.matchAll(/<a:blip r:embed="(rIdM\d+)"\/>/g)].map((match) => match[1]);
  assert.deepEqual(placed, ["rIdM1", "rIdM2", "rIdM3", "rIdM4"]);
  for (const [index, extension] of ["jpeg", "png", "gif", "jpeg"].entries()) {
    assert.ok(relations.includes(`<Relationship Id="rIdM${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${index + 1}.${extension}"/>`));
  }
  assert.deepEqual([...new Set([...main.matchAll(/<wp:docPr id="(\d+)"/g)].map((match) => match[1]))], ["1", "2", "3", "4"]);
  assert.match(main, /<wp:docPr id="2" name="Picture 2" descr="A plate in colour"\/>/);
  // The one link to the web, as a relation that leads outside.
  assert.match(main, /<w:hyperlink r:id="rIdL1" w:history="1"><w:r><w:rPr><w:u w:val="single"\/><\/w:rPr><w:t xml:space="preserve">link to the web<\/w:t><\/w:r><\/w:hyperlink>/);
  assert.ok(relations.includes('<Relationship Id="rIdL1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/garden" TargetMode="External"/>'));
  // The table with lines: three columns, a heading that is repeated, a cell over two columns, one over two rows.
  assert.match(main, /<w:tblGrid>(<w:gridCol w:w="\d+"\/>){3}<\/w:tblGrid><w:tr><w:trPr><w:tblHeader\/><\/w:trPr>/);
  assert.ok(main.includes('<w:gridSpan w:val="2"/>') && main.includes('<w:vMerge w:val="restart"/>') && main.includes("<w:vMerge/>"));
  // Title, author and language travel with the document; nothing in it says when it was made.
  assert.equal(text("docProps/core.xml").replace(/^[^\n]*\n/, ""), '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>A Sampler of Pages</dc:title><dc:creator>Paperloom Samples</dc:creator><dc:language>en</dc:language></cp:coreProperties>');
  assert.ok(!text("word/settings.xml").includes("autoHyphenation"));
  // The same book gives the same document.
  const again = wordParts((await written("book-sampler.epub")).document);
  assert.deepEqual(again.parts.map((part) => Buffer.from(part.data as Uint8Array).toString("base64")), parts.map((part) => Buffer.from(part.data as Uint8Array).toString("base64")));

  assert.equal(xmlText('a < b & "c" > d\u0001\ufffe'), "a &lt; b &amp; &quot;c&quot; &gt; d  ");
});

// --------------------------------------------------------------------------- the task

test("a book becomes a PDF: all of its text in its order, with its title and author, on the paper that was asked for", async () => {
  const fresh = nodeEngine();
  const progress: number[] = [];
  const result = await runJob({ tool: "epub-to-pdf", files: [sampleFile("book-sampler.epub")], options: {}, memoryLimit: 0 }, { ...fresh.host, progress: (fraction) => progress.push(fraction) });
  assert.deepEqual(result.outputs.map((output) => [output.name, output.mime, output.facts]), [["book-sampler.pdf", "application/pdf", { pages: 9, source: "book-sampler.epub", chapters: 7, headings: 9, pictures: 4 }]]);
  assert.deepEqual(result.stats, { books: 1, pages: 9 });
  assert.deepEqual(result.notes, [
    "The bookmarks of the PDF are the 9 headings of the book.",
    "8 links inside the book - to a note, to a chapter - are text in the PDF, not links. Links to the web work.",
    "Not shown: 2 pictures in a format the converter does not read (WebP, SVG and others). Where the book says what such a picture shows, those words stand in its place.",
    "One picture the book names is not in its file.",
    "Not drawn: one drawing written into the text (SVG).",
    "One formula is written as plain text, without the layout of a formula.",
    "Left out: one film, sound or embedded page.",
  ]);
  // The Office module with its fonts, the decoder that unpacks it, and nothing of the engine.
  assert.deepEqual(fresh.loaded, ["brotli", "helper:office", "helper:office-fonts"]);
  assert.ok(progress.length > 3 && progress.every((fraction, index) => index === 0 || fraction >= progress[index - 1]) && progress[progress.length - 1] === 1);

  const text = await textOfPdf(result, fresh.host);
  const flat = text.replace(/\s+/g, " ");
  let at = 0;
  for (const words of ["Chapter One", "The first paragraph of a chapter", "SMALL CAPITALS", "A section", "Chapter Two", "A spade", "3. Dig the bed.", "a. the peas in rows,", "III. Autumn", "When to sow", "November to February", "Chapter Three", "Row on row", "12 Orchard Lane", "Chapter Four", "Plate 1.", "[A diagram]", "Chapter Five", "WRITTEN IN SMALL LETTERS", "On a new page", "Contents", "Chapter Five: What the Style Sheets Say"]) {
    const found = flat.indexOf(words, at);
    assert.ok(found >= 0, `“${words}” does not follow what stands before it`);
    at = found;
  }
  assert.ok(!flat.includes("is not shown") && !flat.includes("Nor is this one"));
  const details = await runJob({ tool: "document-info", files: [{ blob: result.outputs[0].blob, name: "book.pdf" }], options: {}, memoryLimit: 0 }, fresh.host);
  assert.deepEqual([(details.stats.metadata as Record<string, string>).Title, (details.stats.metadata as Record<string, string>).Author, details.stats.pages], ["A Sampler of Pages", "Paperloom Samples", 9]);

  // Larger letters on larger paper take other pages; the same book twice gives the same file.
  const larger = await runJob({ tool: "epub-to-pdf", files: [sampleFile("book-sampler.epub")], options: { pageSize: "a4", fontSize: 16, margin: 30 }, memoryLimit: 0 }, fresh.host);
  assert.notEqual(larger.outputs[0].size, result.outputs[0].size);
  const again = await runJob({ tool: "epub-to-pdf", files: [sampleFile("book-sampler.epub")], options: {}, memoryLimit: 0 }, fresh.host);
  assert.deepEqual(new Uint8Array(await again.outputs[0].blob.arrayBuffer()), new Uint8Array(await result.outputs[0].blob.arrayBuffer()));
});

test("several books in a task: a PDF for each, named after its book, and what is said of one names it", async () => {
  const fresh = nodeEngine();
  const result = await runJob({ tool: "epub-to-pdf", files: [sampleFile("book-older.epub"), sampleFile("book-east-asian.epub"), sampleFile("book-older.epub")], options: {}, memoryLimit: 0 }, fresh.host);
  assert.deepEqual(result.outputs.map((output) => [output.name, output.facts.pages]), [["book-older.pdf", 4], ["book-east-asian.pdf", 2], ["book-older (2).pdf", 4]]);
  assert.deepEqual(result.stats, { books: 3, pages: 10 });
  assert.deepEqual(result.notes, [
    "book-older.epub: The bookmarks of the PDF are the 4 headings of the book.",
    "book-older.epub: One link inside the book - to a note, to a chapter - is text in the PDF, not a link. Links to the web work.",
    "book-east-asian.epub: The bookmarks of the PDF are the 2 headings of the book.",
    "book-east-asian.epub: Text in Chinese, Japanese or Korean is set in Droid Sans Fallback, whatever font the document names; a script beyond those and the Latin, Greek and Cyrillic alphabets appears as empty boxes.",
  ]);
  // The font for those scripts is fetched when a book needs it, and not before.
  assert.ok(fresh.loaded.includes("font:DroidSansFallback"));
  const text = await textOfPdf(result, fresh.host, 1);
  // The line ends of the file between its sentences are no spaces on the page - nor the one that stands before an element.
  assert.ok(text.replace(/[\n\r]+/g, "").includes("庭には二羽の鶏がいる。春になると花が咲く。漢字には読みが付く。"), text.slice(0, 200));
  // One book that cannot be read ends the task, and names the book.
  const thrown = await failure(runJob({ tool: "epub-to-pdf", files: [sampleFile("book-older.epub"), sampleFile("book-damaged.epub")], options: {}, memoryLimit: 0 }, fresh.host));
  assert.deepEqual([code(thrown), knownFailure(thrown)?.detail.file], ["CORRUPT_FILE", "book-damaged.epub"]);
});

test("what the page is told of a book when it is chosen, and what a conversion is estimated to take", async () => {
  const fresh = nodeEngine();
  const asked = await runJob({ tool: "describe-document", files: [sampleFile("book-sampler.epub")], options: { tool: "epub-to-pdf" }, memoryLimit: 0 }, fresh.host);
  assert.deepEqual(asked.outputs, []);
  assert.deepEqual(
    { kind: asked.stats.kind, chapters: asked.stats.chapters, headings: asked.stats.headings, pictures: asked.stats.pictures, tables: asked.stats.tables, wideText: asked.stats.wideText, holds: asked.stats.holds, caution: asked.stats.caution },
    { kind: "epub", chapters: 7, headings: 9, pictures: 4, tables: 2, wideText: false, holds: "7 chapters, 4 pictures, 2 tables", caution: "2 of its pictures are in a format that cannot be shown (WebP, SVG and others)." },
  );
  assert.deepEqual(fresh.loaded, []);
  const estimate = asked.stats.estimateBytes as number;
  assert.ok(estimate > OFFICE_MEMORY.fixedBytes + OFFICE_MEMORY.documentBytes && estimate < OFFICE_MEMORY.fixedBytes + 40 * MB, `${Math.round(estimate / MB)} MB`);
  // The page judges a task by what the book was found to take; a book it knows nothing of yet counts by its size.
  assert.deepEqual(MEMORY_MODELS["epub-to-pdf"], MEMORY_MODELS["word-to-pdf"]);
  assert.equal(estimatePeakBytes("epub-to-pdf", [2 * MB]), OFFICE_MEMORY.fixedBytes + 6 * MB);
  assert.equal(estimatePeakBytes("epub-to-pdf", [2 * MB, MB], {}, { documents: [400 * MB, 250 * MB] }), 400 * MB);

  // What 25 books took, each measured in a process of its own with the module that ships
  // (docs/20-phase-4c-verification.md): eight books of text, a novel with 165 illustrations, and sixteen books of
  // pictures made for the measurement. The estimate is never below what a book took, and not far above: within
  // half again for a book of text, and within two and a third times for a book of pictures - whose pictures the
  // estimate knows by their size, and not by how well they pack. Each line: letters, bytes of the text part,
  // paragraphs, cells, bytes of the pictures unpacked and packed, bytes of the largest picture unpacked, bytes of
  // the document, and what the memory of the module grew by.
  const measured: Array<[string, "text" | "pictures", number, number, number, number, number, number, number, number, number]> = [
    ["a novella of four pages", "text", 4422, 16381, 82, 0, 0, 0, 0, 20804, 9502720],
    ["Alice's Adventures in Wonderland", "text", 162336, 409102, 879, 24, 2649600, 104775, 2649600, 519050, 59310080],
    ["Frankenstein, in the older format", "text", 437318, 627322, 883, 28, 5818500, 79067, 5818500, 711583, 99024896],
    ["Hongloumeng, in Chinese", "text", 894065, 2744412, 488, 0, 11520000, 49495, 11520000, 2799054, 248184832],
    ["Leaves of Grass", "text", 746607, 4382336, 1256, 377, 2253000, 260800, 2253000, 4648273, 322306048],
    ["Les Miserables, the first volume, in French", "text", 669310, 1353715, 3041, 5, 11520000, 63114, 11520000, 1421999, 193789952],
    ["Moby Dick", "text", 1233712, 1924578, 3038, 39, 12771840, 142665, 12771840, 2072412, 283705344],
    ["On the Origin of Species", "text", 948752, 1234826, 829, 22, 4718592, 251944, 4718592, 1492625, 189071360],
    ["Pride and Prejudice with 165 illustrations", "pictures", 730647, 1444145, 2506, 208, 125279094, 24512383, 10243584, 25983956, 485031936],
    ["30 photographs of 2 megapixels, JPEG, with much grain", "pictures", 299, 31047, 61, 0, 172800000, 17066994, 5760000, 17106538, 368574464],
    ["8 photographs of 8 megapixels, JPEG, with much grain", "pictures", 80, 8724, 17, 0, 191766528, 18935607, 23970816, 18949838, 451870720],
    ["30 grey photographs of 2 megapixels, JPEG, with much grain", "pictures", 299, 31047, 61, 0, 57600000, 19794458, 1920000, 19834002, 227344384],
    ["30 photographs of 2 megapixels, JPEG, smooth", "pictures", 299, 31047, 61, 0, 172800000, 3269474, 5760000, 3309018, 205783040],
    ["12 photographs of 2 megapixels, progressive JPEG", "pictures", 119, 12777, 25, 0, 69120000, 8293217, 5760000, 8312043, 164102144],
    ["6 photographs of 2 megapixels, JPEG in four inks", "pictures", 62, 6708, 13, 0, 46080000, 2528698, 7680000, 2540645, 61210624],
    ["12 photographs of 2 megapixels, PNG, with much grain", "pictures", 119, 12777, 25, 0, 69120000, 55271094, 5760000, 55289906, 681246720],
    ["12 photographs of 2 megapixels, PNG, smooth", "pictures", 119, 12777, 25, 0, 69120000, 35030185, 5760000, 35048997, 552534016],
    ["3 photographs of 8 megapixels, PNG, smooth", "pictures", 35, 3684, 7, 0, 71912448, 36417920, 23970816, 36426436, 599064576],
    ["12 photographs of 2 megapixels, PNG with transparency", "pictures", 119, 12777, 25, 0, 92160000, 41457954, 7680000, 41476766, 619708416],
    ["12 grey photographs of 2 megapixels, PNG, with much grain", "pictures", 119, 12777, 25, 0, 23040000, 18421771, 1920000, 18440583, 216334336],
    ["12 grey pictures of 2 megapixels, PNG with 16 bits", "pictures", 119, 12777, 25, 0, 23040000, 37892163, 1920000, 37910975, 315752448],
    ["12 photographs of 2 megapixels, PNG with a list of 256 colours", "pictures", 119, 12777, 25, 0, 69120000, 16649048, 5760000, 16667860, 262340608],
    ["12 drawings of 2 megapixels, PNG", "pictures", 119, 12777, 25, 0, 69120000, 972161, 5760000, 990973, 87490560],
    ["12 drawings of 2 megapixels, GIF", "pictures", 119, 12777, 25, 0, 92160000, 1385801, 7680000, 1404613, 149749760],
    ["6 photographs of 2 megapixels, BMP", "pictures", 62, 6708, 13, 0, 46080000, 34560324, 7680000, 34572263, 321060864],
  ];
  assert.equal(measured.length, 25);
  for (const [book, kind, characters, textBytes, paragraphs, cells, pictureBytes, pictureFileBytes, largestPictureBytes, documentBytes, grew] of measured) {
    const counts: BookCounts = { chapters: 1, paragraphs, headings: 0, pictures: 0, picturePixels: 0, pictureBytes, pictureFileBytes, largestPictureBytes, tables: 0, cells, characters, links: 0 };
    const estimated = bookBytes(counts, textBytes, documentBytes) - OFFICE_MEMORY.fixedBytes;
    const above = kind === "text" ? 1.5 : 2.34;
    assert.ok(estimated >= grew && estimated <= grew * above + 16 * MB, `${book}: estimated ${Math.round(estimated / MB)} MB, took ${Math.round(grew / MB)} MB`);
    // Where photographs are stored as PNG the estimate is nearest to what they take: an eighth above.
    assert.ok(estimated >= grew * 1.1, `${book}: estimated ${Math.round(estimated / MB)} MB, took ${Math.round(grew / MB)} MB`);
  }
  assert.deepEqual(BOOK_MEMORY, { characterBytes: 135, textFactor: 53, paragraphBytes: 12_500, pictureFactor: 1.5, pictureFileFactor: 11, largestPictureFactor: 2, proseBytes: 250, pageCharacters: 2_150 });
  // What the page says a device can take: a book of plain text of so many pages - nothing where the budget is below what is fixed.
  assert.deepEqual([bookCapacity(1200 * MB).pages, bookCapacity(400 * MB).pages, bookCapacity(100 * MB).pages], [2000, 440, 0]);

  // A book that cannot fit is turned away with what it holds, before the converter is fetched.
  const small = nodeEngine();
  const thrown = await failure(runJob({ tool: "epub-to-pdf", files: [sampleFile("book-sampler.epub")], options: {}, memoryLimit: 100 * MB }, small.host));
  assert.equal(code(thrown), "TOO_LARGE_FOR_DEVICE");
  assert.match(knownFailure(thrown)?.message ?? "", /^“book-sampler\.epub” is too large to be converted on this device: it holds 7 chapters, 4 pictures, 2 tables\. Converting it would take about 1\d\d MB of memory, and this device gives a task 100 MB\. Nothing was changed\.$/);
  assert.deepEqual(small.loaded, []);
});

test("an archive is opened for reading by name: what it holds, what it does not, and what is not what the archive says", async () => {
  const sampler = sampleFile("book-sampler.epub");
  const archive = openArchive(await bytesOf(sampler));
  assert.ok(archive);
  assert.equal(archive.names[0], "mimetype");
  assert.equal(new TextDecoder().decode((await archive.read("mimetype"))?.data), "application/epub+zip");
  assert.equal(archive.sizeOf("mimetype"), 20);
  // A packed part and a stored one, each whole and sound.
  const sheet = await archive.read("OEBPS/styles/book.css");
  assert.ok(sheet?.sound && new TextDecoder().decode(sheet.data).startsWith('@charset "utf-8";'));
  const cover = await archive.read("OEBPS/images/cover.jpg");
  assert.ok(cover?.sound && cover.data[0] === 0xff && cover.data[1] === 0xd8 && cover.data.length === archive.sizeOf("OEBPS/images/cover.jpg"));
  assert.equal(await archive.read("OEBPS/nothing.xhtml"), null);
  assert.equal(archive.sizeOf("OEBPS/nothing.xhtml"), null);
  // A part that is not what the archive says of it is handed out, and said to be unsound.
  const damaged = openArchive(await bytesOf(sampleFile("book-damaged.epub")));
  assert.equal((await damaged?.read("OEBPS/c1.xhtml"))?.sound, false);
  assert.equal((await damaged?.read("OEBPS/book.opf"))?.sound, true);
  assert.equal(openArchive(await bytesOf(sampleFile("report.pdf"))), null);
  assert.equal(openArchive(new Uint8Array(0)), null);
});
