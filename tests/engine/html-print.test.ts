/**
 * HTML to PDF (src/lib/html-print.ts): the parts that need no browser - the rules the tool adds
 * to a document, the styles of a document without the addresses of other files, what is said
 * about what was left out, and how the bytes of a file become text.
 *
 * What is done to the document itself needs the parser of a browser, and is looked at there: in
 * the frame of the page, in every browser of the verification (tests/ui/local-tools.mjs).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeHtml, documentKey, FRAME_POLICY, FRAME_SANDBOX, leftOutInWords, MARGINS, PAPER, printRules, printSettings, withoutAddresses, withoutHandlers } from "../../src/lib/html-print";
import { ALL_TOOLS } from "../../src/lib/tools/registry";

test("the frame may be read and printed, and nothing else; its document may hold what is written into it, and nothing else", () => {
  assert.deepEqual(FRAME_SANDBOX.split(" ").sort(), ["allow-modals", "allow-same-origin"]);
  // No scripts, no forms, no windows, no way to the top: none of those rights is named.
  for (const right of ["allow-scripts", "allow-forms", "allow-popups", "allow-top-navigation", "allow-downloads"]) {
    assert.ok(!FRAME_SANDBOX.includes(right), right);
  }
  const policy = Object.fromEntries(FRAME_POLICY.split(";").map((part) => part.trim().split(/\s+(.*)/s).slice(0, 2)));
  assert.deepEqual(policy, { "default-src": "'none'", "style-src": "'unsafe-inline'", "img-src": "data:", "font-src": "data:" });
  // Nothing in it names an address, this site or a scheme a request could be made with.
  assert.ok(!/'self'|https?:|blob:|\*/.test(FRAME_POLICY));
});

test("the options of the tool are the paper sizes and margins the rules know", () => {
  const tool = ALL_TOOLS.find((candidate) => candidate.slug === "html-to-pdf");
  const choices = (key: string): string[] => {
    const field = tool?.fields.find((candidate) => candidate.key === key);
    return field && (field.type === "select" || field.type === "segmented") ? field.choices.map((choice) => choice.value) : [];
  };
  assert.deepEqual(choices("pageSize").sort(), Object.keys(PAPER).sort());
  assert.deepEqual(choices("margin").sort(), Object.keys(MARGINS).sort());
  assert.deepEqual(choices("orientation"), ["portrait", "landscape"]);
  // What the form starts with is what the rules take when nothing is said.
  const defaults = Object.fromEntries((tool?.fields ?? []).map((field) => [field.key, "default" in field ? field.default : undefined]));
  assert.deepEqual(printSettings(defaults), printSettings({}));
  assert.deepEqual(printSettings({}), { pageSize: "a4", orientation: "portrait", margin: "small", printBackground: true });
  // A value the tool does not know is not passed on into a style sheet.
  assert.deepEqual(printSettings({ pageSize: "a4; } body { display: none", orientation: "sideways", margin: "-5mm", printBackground: "no" }), { pageSize: "a4", orientation: "portrait", margin: "small", printBackground: true });
  assert.deepEqual(printSettings({ pageSize: "legal", orientation: "landscape", margin: "none", printBackground: false }), { pageSize: "legal", orientation: "landscape", margin: "none", printBackground: false });
});

test("the rules say the paper in millimetres, turned for landscape, with its margins - and backgrounds only where they are wanted", () => {
  assert.equal(printRules(printSettings({})), "@page { size: 210mm 297mm; margin: 10mm; }\nhtml, body, *, *::before, *::after { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }");
  assert.equal(printRules(printSettings({ pageSize: "letter", orientation: "landscape", margin: "none", printBackground: false })), "@page { size: 279.4mm 215.9mm; margin: 0mm; }");
  assert.equal(printRules(printSettings({ pageSize: "a3", margin: "big", printBackground: false })), "@page { size: 297mm 420mm; margin: 20mm; }");
  assert.equal(printRules(printSettings({ pageSize: "a5", orientation: "landscape", printBackground: false })), "@page { size: 210mm 148mm; margin: 10mm; }");
  assert.equal(printRules(printSettings({ pageSize: "legal", printBackground: false })), "@page { size: 215.9mm 355.6mm; margin: 10mm; }");
});

test("styles lose the addresses of other files, and nothing else", () => {
  const clean = (css: string) => withoutAddresses(css);
  // A picture or a font behind an address: `none`, which is what a browser makes of a file it may not fetch.
  assert.deepEqual(clean("body { background: url(https://elsewhere.example/bg.png) no-repeat; }"), { css: "body { background: none no-repeat; }", addresses: 1, imports: 0 });
  assert.deepEqual(clean('a { background-image: url( "pictures/a b.png" ) } b { list-style-image: url(\'../x.gif\') }'), { css: "a { background-image: none } b { list-style-image: none }", addresses: 2, imports: 0 });
  assert.deepEqual(clean("@font-face { font-family: X; src: url(//fonts.example/x.woff2) format('woff2'), url(/x.ttf); }"), { css: "@font-face { font-family: X; src: none format('woff2'), none; }", addresses: 2, imports: 0 });
  // Written into the styles themselves, or a place in the document: untouched.
  for (const kept of [
    "i { background: url(data:image/png;base64,AAAA) }",
    'i { background: url("data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\'/>") }',
    "path { fill: url(#gradient); filter: url('#blur') }",
    "@font-face { font-family: Y; src: url(DATA:font/woff2;base64,d09GMg==) }",
    "p { color: red; content: 'url is a word' }",
    "",
  ]) {
    assert.deepEqual(clean(kept), { css: kept, addresses: 0, imports: 0 }, kept);
  }
  // A rule that takes in another style sheet goes whole, however it is written - and is not counted a second time as an address.
  assert.deepEqual(clean('@import url("imported.css"); p { color: red }'), { css: " p { color: red }", addresses: 0, imports: 1 });
  assert.deepEqual(clean("@import 'a.css' screen and (min-width: 10px);\n@IMPORT url(b.css) print;\nh1 { margin: 0 }"), { css: "\n\nh1 { margin: 0 }", addresses: 0, imports: 2 });
  assert.deepEqual(clean("@import url(https://fonts.example/css?family=A|B&display=swap)"), { css: "", addresses: 0, imports: 1 });
  // An address whose closing bracket is written as part of the name: what is left of it is no address any more.
  const odd = clean('i { background: url("a)b.png") }');
  assert.ok(!/url\(/i.test(odd.css.replace('url("a)b.png")', "")) || odd.css === 'i { background: url("a)b.png") }');
});

test("what was left out is said in whole sentences, and nothing is said when nothing was", () => {
  const none = { scripts: 0, pictures: 0, styleSheets: 0, styleAddresses: 0, embedded: 0 };
  assert.deepEqual(leftOutInWords(none), []);
  assert.deepEqual(leftOutInWords({ ...none, pictures: 1 }), ["Not shown: one picture that is not part of this file but lies behind an address. Nothing is fetched from anywhere."]);
  assert.deepEqual(leftOutInWords({ ...none, pictures: 3, styleSheets: 1 }), ["Not shown: 3 pictures and one style sheet that are not part of this file but lie behind an address. Nothing is fetched from anywhere."]);
  assert.deepEqual(leftOutInWords({ scripts: 2, pictures: 1200, styleSheets: 2, styleAddresses: 1, embedded: 1 }), [
    "Not shown: 1,200 pictures, 2 style sheets and one picture or font named in the styles that are not part of this file but lie behind an address. Nothing is fetched from anywhere.",
    "Left out: one embedded page, plug-in or media file.",
    "2 scripts were not run: what a script would have written into the page is not there.",
  ]);
  assert.deepEqual(leftOutInWords({ ...none, scripts: 1 }), ["One script was not run: what a script would have written into the page is not there."]);
  assert.deepEqual(leftOutInWords({ ...none, styleAddresses: 4 }), ["Not shown: 4 pictures or fonts named in the styles that are not part of this file but lie behind an address. Nothing is fetched from anywhere."]);
});

test("event handlers are taken out of the text of a document before a browser reads it, and nothing else is touched", () => {
  const clean = (html: string): string => withoutHandlers(html).html;
  // However they are written: with either kind of quotes, without any, without a value, in capitals, crowded.
  assert.equal(clean(`<body onload="go()" class="a"><p onclick='x("y")' id=p>one</p></body>`), `<body  class="a"><p  id=p>one</p></body>`);
  assert.equal(clean("<p ONCLICK=go() id=p>two</p>"), "<p  id=p>two</p>");
  assert.equal(clean("<input onfocus disabled>"), "<input  disabled>");
  assert.equal(clean(`<a href="#x"onclick="go()">three</a>`), `<a href="#x">three</a>`);
  assert.equal(clean(`<br/onclick="go()">`), "<br/>");
  assert.equal(clean(`<img src="data:," onerror = "go()" alt="a > b">`), `<img src="data:,"  alt="a > b">`);
  assert.deepEqual(withoutHandlers(`<p onclick="a" onmouseover="b" ondblclick="c">x</p>`), { html: "<p   >x</p>", removed: 3 });
  // A handler that is never closed takes the rest with it, as it does in a browser.
  assert.equal(clean(`<p onclick="go()>four</p>`), "<p ");

  // What is no attribute of a start tag stays as it is written, letter for letter.
  for (const untouched of [
    "<p>the word onclick=\"go()\" in a sentence, and one = two</p>",
    "<p title=' onclick=\"go()\" '>an attribute that speaks of one</p>",
    "<p data-onclick=\"x\" known=\"one\" consonant>names that only hold the letters</p>",
    "<!-- <p onclick=\"go()\">in a remark</p> -->",
    "<!--> <p>after the shortest remark</p>",
    "<textarea><p onclick=\"go()\">shown as text</p></textarea>",
    "<title><b onclick=\"go()\">a title</b></title>",
    "<style>p[onclick=\"go()\"] { color: red } /* <p onclick=\"x\"> */</style>",
    "<script>if (a < b) { document.write('<p onclick=\"go()\">x</p>'); }</script>",
    "<xmp><p onclick=\"go()\">an example</p></xmp>",
    "<svg><text><![CDATA[<p onclick=\"go()\">]]></text></svg>",
    "<p>1 < 2 onclick=\"x\" and 3 > 2</p>",
    "<!DOCTYPE html><p>plain</p>",
    "",
  ]) {
    assert.deepEqual(withoutHandlers(untouched), { html: untouched, removed: 0 }, untouched);
  }
  // Every attribute whose name begins with "on" goes, as it does after the reading: a name is not looked up in a list.
  assert.equal(clean('<p only="one" on="1" once id="p">x</p>'), '<p    id="p">x</p>');
  // After an element that holds text only, reading goes on as before.
  assert.equal(clean(`<script>var a = "<p onclick='x'>";</script><p onclick="go()">five</p>`), `<script>var a = "<p onclick='x'>";</script><p >five</p>`);
  assert.equal(clean(`<textarea onfocus="go()">a <b onclick="x"></textarea><b onclick="y">six</b>`), `<textarea >a <b onclick="x"></textarea><b >six</b>`);
  // Everything after <plaintext> is text.
  assert.equal(clean(`<p onclick="go()">seven</p><plaintext><p onclick="x">`), `<p >seven</p><plaintext><p onclick="x">`);
});

test("a document has a short name of its own: the page makes a frame for every document by it", () => {
  const first = documentKey("<p>one</p>");
  assert.match(first, /^10-[0-9a-f]{1,8}$/);
  assert.equal(documentKey("<p>one</p>"), first);
  // Another text, another order of the same letters, another paper in the rules: another name.
  for (const other of ["<p>two</p>", "<p>eno</p>", "<p>one</p> ", ""]) {
    assert.notEqual(documentKey(other), first, other);
  }
  const rules = (paper: string): string => `<style>${printRules(printSettings({ pageSize: paper }))}</style>`;
  assert.notEqual(documentKey(rules("a4")), documentKey(rules("letter")));
  assert.notEqual(documentKey(`<style>${printRules(printSettings({ printBackground: true }))}</style>`), documentKey(`<style>${printRules(printSettings({ printBackground: false }))}</style>`));
});

test("the bytes of a file become the text a browser would make of them", () => {
  const bytes = (text: string, encoding: BufferEncoding = "latin1"): Uint8Array => Uint8Array.from(Buffer.from(text, encoding));
  // A mark at the start says it.
  assert.equal(decodeHtml(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes("<p>Zürich</p>", "utf8")])), "<p>Zürich</p>");
  assert.equal(decodeHtml(Uint8Array.from([0xff, 0xfe, ...bytes("<p>Zürich €</p>", "utf16le")])), "<p>Zürich €</p>");
  assert.equal(decodeHtml(Uint8Array.from([0xfe, 0xff, ...Buffer.from("<p>Zürich</p>", "utf16le").swap16()])), "<p>Zürich</p>");
  // The file says it of itself, in either of the two ways there are. (The dash and the sign of
  // the euro, which the code page of Windows has where Latin-1 has none, are looked at in a
  // browser - tests/ui/local-tools.mjs: Node reads that code page as Latin-1.)
  assert.equal(decodeHtml(bytes('<meta charset="windows-1252"><p>Caf\xe9 Z\xfcrich</p>')), '<meta charset="windows-1252"><p>Café Zürich</p>');
  assert.equal(decodeHtml(bytes('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=ISO-8859-2"><p>\xb3\xf3d\xbc</p>')), '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=ISO-8859-2"><p>łódź</p>');
  assert.equal(decodeHtml(Uint8Array.from(Buffer.from([...bytes('<meta charset=shift_jis><p>'), 0x93, 0xfa, 0x96, 0x7b, ...bytes("</p>")]))), "<meta charset=shift_jis><p>日本</p>");
  // It says nothing: UTF-8 where the bytes are UTF-8, the code page of Windows where they are not.
  assert.equal(decodeHtml(bytes("<p>Zürich 日本</p>", "utf8")), "<p>Zürich 日本</p>");
  assert.equal(decodeHtml(bytes("<p>Z\xfcrich</p>")), "<p>Zürich</p>");
  // It names an encoding no browser knows, or one it cannot be in: the bytes decide.
  assert.equal(decodeHtml(bytes('<meta charset="klingon-8"><p>Zürich</p>', "utf8")), '<meta charset="klingon-8"><p>Zürich</p>');
  assert.equal(decodeHtml(bytes('<meta charset="utf-16"><p>plain</p>')), '<meta charset="utf-16"><p>plain</p>');
  assert.equal(decodeHtml(new Uint8Array(0)), "");
});
