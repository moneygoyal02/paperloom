"""Writes the e-books of the engine check: the samples of EPUB to PDF.

    engine/.venv/Scripts/python scripts/make-book-samples.py <target folder> [--only <name> ...]

EPUB to PDF reads a book, writes it as a Word document and has the Office module set that on
pages (src/engine/book.ts). None of these books is a real one: each was written for what it has
to show.

    book-sampler.epub        what a book can hold, a chapter for each kind: plain text with
                             emphasis, entities, links and notes; lists and tables; verse and
                             code in fixed lines; pictures in the formats that are read and in
                             those that are not; what style sheets say. EPUB 3, with a
                             navigation document and a cover that is a drawing around a picture.
    book-older.epub          a book in the older format (EPUB 2): a table of contents of its
                             own kind (NCX), a chapter whose name has a space in it and is
                             written as an address, one in UTF-16, one that is named in other
                             capitals than its file has, entities by name, styles in the chapter.
    book-east-asian.epub     Japanese and Chinese text, with reading aids above the characters
                             and lines that end where the file breaks them
    book-unmarked.epub       a book that marks none of its text as a heading
    book-fonts-hidden.epub   a book that brings a font and hides it from other programs, as
                             many books do: that is no protection of the book
    book-protected.epub      a book whose chapters are encrypted (DRM): it is refused
    book-damaged.epub        a book of which one chapter is not what the archive says
    book-chapter-gone.epub   a book that names a chapter its file does not hold
    book-empty.epub          a book whose only chapter shows nothing
    book-without-list.epub   an archive that is no book: it has no list of its files

The samples are written once and then kept (scripts/make-engine-reference.mjs). The archives
carry no time of day, so the same script gives the same books - as far as the library that
packs the pictures (Pillow) packs them the same way.
"""

from __future__ import annotations

import io
import sys
import zipfile
import zlib
from pathlib import Path

from PIL import Image, ImageDraw

CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="{path}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""


def archive(target: Path, files: list[tuple[str, bytes | str]], stored: tuple[str, ...] = ()) -> None:
    """An EPUB: `mimetype` first and unpacked, as the format wants it; no entry carries a time."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        entries = [("mimetype", "application/epub+zip"), *files]
        for name, content in entries:
            data = content.encode("utf-8") if isinstance(content, str) else content
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            packed = name != "mimetype" and name not in stored and not name.lower().endswith((".jpg", ".png", ".gif", ".webp"))
            info.compress_type = zipfile.ZIP_DEFLATED if packed else zipfile.ZIP_STORED
            info.external_attr = 0o644 << 16
            book.writestr(info, data, compresslevel=9 if packed else None)
    target.write_bytes(buffer.getvalue())


def page(title: str, body: str, sheet: str | None = "../styles/book.css", head: str = "") -> str:
    link = f'<link rel="stylesheet" type="text/css" href="{sheet}"/>' if sheet else ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">\n'
        f"<head><title>{title}</title>{link}{head}</head>\n<body>\n{body}\n</body>\n</html>\n"
    )


def package(title: str, author: str, language: str, items: list[tuple[str, str, str, str]], spine: list[str], version: str = "3.0", extra: str = "", spine_attributes: str = "") -> str:
    manifest = "\n".join(f'    <item id="{identifier}" href="{href}" media-type="{kind}"{f" properties=\"{properties}\"" if properties else ""}/>' for identifier, href, kind, properties in items)
    order = "\n".join(f"    <itemref idref=\"{entry}\"/>" if not entry.endswith("!") else f"    <itemref idref=\"{entry[:-1]}\" linear=\"no\"/>" for entry in spine)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="{version}" unique-identifier="id" xml:lang="{language}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:paperloom:sample:{title.lower().replace(" ", "-")}</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator>{author}</dc:creator>
    <dc:language>{language}</dc:language>
    <meta property="dcterms:modified">2026-12-07T00:00:00Z</meta>{extra}
  </metadata>
  <manifest>
{manifest}
  </manifest>
  <spine{spine_attributes}>
{order}
  </spine>
</package>
"""


# --------------------------------------------------------------------------- pictures


def packed(picture: Image.Image, kind: str, **settings) -> bytes:
    buffer = io.BytesIO()
    picture.save(buffer, kind, **settings)
    return buffer.getvalue()


def cover_picture() -> bytes:
    picture = Image.new("RGB", (600, 800), (238, 229, 208))
    draw = ImageDraw.Draw(picture)
    draw.rectangle((40, 40, 560, 760), outline=(92, 64, 51), width=6)
    for row in range(6):
        for column in range(4):
            left, top = 110 + column * 100, 220 + row * 70
            draw.ellipse((left, top, left + 60, top + 44), fill=(96 + row * 12, 140 + column * 14, 88))
    draw.rectangle((110, 110, 490, 170), fill=(92, 64, 51))
    return packed(picture, "JPEG", quality=85)


def plate_picture() -> bytes:
    picture = Image.new("RGB", (300, 200), (255, 255, 255))
    draw = ImageDraw.Draw(picture)
    for band in range(10):
        draw.rectangle((band * 30, 0, band * 30 + 29, 199), fill=(30 + band * 22, 120, 220 - band * 18))
    draw.ellipse((90, 40, 210, 160), fill=(250, 214, 60), outline=(60, 60, 60), width=3)
    return packed(picture, "PNG", optimize=True)


def grey_picture() -> bytes:
    picture = Image.new("L", (400, 300), 255)
    draw = ImageDraw.Draw(picture)
    for ring in range(12):
        draw.ellipse((20 + ring * 14, 10 + ring * 11, 380 - ring * 14, 290 - ring * 11), outline=20 + ring * 18, width=5)
    return packed(picture, "JPEG", quality=80)


def mark_picture() -> bytes:
    picture = Image.new("P", (24, 24), 0)
    picture.putpalette([255, 255, 255, 180, 40, 40] + [0, 0, 0] * 254)
    draw = ImageDraw.Draw(picture)
    draw.polygon([(12, 2), (22, 22), (2, 22)], fill=1)
    return packed(picture, "GIF")


def other_picture() -> bytes:
    picture = Image.new("RGB", (160, 120), (40, 90, 160))
    ImageDraw.Draw(picture).rectangle((30, 30, 130, 90), fill=(240, 240, 240))
    return packed(picture, "WEBP", quality=80)


DIAGRAM = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80" viewBox="0 0 200 80"><rect x="4" y="4" width="192" height="72" fill="none" stroke="black"/><text x="20" y="46">A diagram</text></svg>\n'

# --------------------------------------------------------------------------- the sampler

SHEET = """@charset "utf-8";
@font-face { font-family: "Sampler Serif"; src: url("../fonts/sampler.otf"); }
body { font-family: "Sampler Serif", Georgia, serif; font-size: 16px; margin: 5%; }
p { margin: 0; text-indent: 1.5em; text-align: justify; }
p.first, h1 + p { text-indent: 0; }
p:first-letter { font-size: 3em; }
a[href] { color: navy; }
h1 { text-align: center; font-weight: normal; font-size: 1.6em; margin: 2em 0 1em; }
h2 { font-size: 1.2em; margin: 1.5em 0 0.5em; }
h3 { font-size: 1em; font-style: italic; font-weight: normal; margin: 1em 0 0.25em; }
blockquote { margin: 1em 2em; }
blockquote p { text-indent: 0; }
.sc { font-variant: small-caps; }
.center { text-align: center; text-indent: 0; }
.right { text-align: right; text-indent: 0; }
.left { text-align: left; }
.upper { text-transform: uppercase; }
.big { font-size: 1.5em; }
.tiny { font-size: x-small; }
.italic { font-style: italic; }
.bold { font-weight: 700; }
.underline { text-decoration: underline; }
.strike { text-decoration: line-through; }
.mono { font-family: "Courier New", monospace; }
.sans { font-family: Helvetica, Arial, sans-serif; }
.hidden { display: none; }
.hanging { text-indent: -2em; margin-left: 2em; }
.indented { margin-left: 3em; }
.newpage { page-break-before: always; }
.figure { text-align: center; margin: 1em 0; }
.figure p, p.caption { text-align: center; text-indent: 0; font-size: 0.9em; font-style: italic; }
.poem { margin: 1em 0 1em 2em; }
.poem .line { display: block; }
.poem .line.indent { margin-left: 2em; }
ol.roman { list-style-type: upper-roman; }
ul.plain { list-style: none; padding-left: 0; margin-left: 1em; }
table.lined { border-collapse: collapse; margin: 1em auto; }
table.lined td, table.lined th { border: 1px solid black; padding: 2px 6px; }
nav ol { list-style-type: none; }
aside { font-size: 0.9em; margin-top: 2em; }
aside p { text-indent: 0; }
@media screen and (max-width: 600px) { p { font-size: 30px; text-align: left; } }
@media print { .onpaper { font-style: italic; } }
"""

COVER = page(
    "Cover",
    '<div style="text-align: center; padding: 0; margin: 0;">\n'
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="100%" height="100%" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid meet">'
    '<image width="600" height="800" xlink:href="../images/cover.jpg"/></svg>\n</div>',
)

CHAPTER_1 = page(
    "Plain Text",
    """<h1 id="one">Chapter One<br/>Plain Text</h1>
<p class="first">The first paragraph of a chapter begins at the margin, and every one after it is moved in by a little, as in a printed book. The lines run from one edge to the other, and a long word may be divided at the end of a line where the language allows it.</p>
<p>A sentence can hold <em>emphasis</em> and <strong>strong words</strong>, a name in <span class="sc">Small Capitals</span>, a formula like E = mc<sup>2</sup> or H<sub>2</sub>O, some <small>small print</small>, a <a href="https://example.org/garden">link to the web</a>, a <a href="ch2.xhtml#lists">link to another chapter</a>, and the number of a note.<a id="fnref1" href="#fn1" epub:type="noteref"><sup>1</sup></a></p>
<p>Some characters are written by their names or numbers: caf&#233; &#8212; na&#239;ve, &#8220;quoted&#8221;, &#x20AC;5, a trade mark&#x2122;, a space that does not break: 10&#160;km, AT&amp;T, and 3 &lt; 4.</p>
<p>A line can be<br/>broken in two.</p>
<hr/>
<blockquote><p>What you plant in the spring you will not regret in the autumn.</p><p class="right">&#8212; the gardener</p></blockquote>
<p>She said <q>plant it in spring</q> and went on digging.</p>
<h2 id="section">A section</h2>
<p class="first">Sections have headings of their own, one rank below the chapter.</p>
<h3>A subsection</h3>
<p class="first">And subsections one rank below that. <span class="onpaper">This sentence is in italics on paper only.</span></p>
<aside epub:type="footnote" id="fn1"><p>1. A note, at the end of its chapter.</p></aside>""",
)

CHAPTER_2 = page(
    "Lists and Tables",
    """<h1 id="lists">Chapter Two<br/>Lists and Tables</h1>
<p class="first">What a gardener needs:</p>
<ul><li>A spade</li><li>A rake<ul><li>one with a long handle</li><li>one with a short handle</li></ul></li><li><p>Twine</p><p>An item can have a second paragraph, which stands under the first without a sign of its own.</p></li></ul>
<p class="first">The steps, from the third on:</p>
<ol start="3"><li>Dig the bed.</li><li>Sow the seed:<ol type="a"><li>the peas in rows,</li><li>the beans in a ring.</li></ol></li><li>Water it.</li></ol>
<ol class="roman"><li>Spring</li><li>Summer</li><li>Autumn</li><li>Winter</li></ol>
<ul class="plain"><li>An item without a sign</li><li>and another one.</li></ul>
<dl><dt>Loam</dt><dd>Soil of sand, silt and clay.</dd><dt>Mulch</dt><dd>What is laid over the soil to keep it damp.</dd></dl>
<table class="lined"><caption>When to sow</caption><thead><tr><th>Plant</th><th>Sow</th><th>Harvest</th></tr></thead>
<tbody><tr><td>Peas</td><td>March</td><td>June</td></tr><tr><td rowspan="2">Beans</td><td>May</td><td>August</td></tr><tr><td colspan="2">and again in July, for the autumn</td></tr><tr><td>Kale</td><td>June</td><td>November to February</td></tr></tbody></table>
<table><tr><td>A table without lines</td><td>has a second cell</td></tr><tr><td>and a second row</td><td>like this one.</td></tr></table>
<p>A paragraph after the tables.</p>""",
)

CHAPTER_3 = page(
    "Lines That Stay",
    """<h1 id="lines">Chapter Three<br/>Lines That Stay</h1>
<p class="first">Verse keeps its lines, and the spaces they begin with:</p>
<pre>
    Row on row
  the beans climb up,
        and up,
and a very long line of verse that does not fit between the margins of a small page is carried over to the next line instead of being cut off at the edge.
</pre>
<div class="poem"><span class="line">The spade is in the shed,</span><span class="line indent">the seed is in the bed,</span><span class="line">the rain is overhead.</span></div>
<p class="first" style="white-space: pre-line">12 Orchard Lane
Appleby
AB1 2CD</p>
<p>Type <code>sow --rows 3</code> and press <kbd>Enter</kbd>.</p>""",
)

CHAPTER_4 = page(
    "Pictures",
    """<h1 id="pictures">Chapter Four<br/>Pictures</h1>
<div class="figure"><img src="../images/plate.png" alt="A plate in colour"/><p class="caption">Plate 1. A picture in colour, with its caption.</p></div>
<p class="first">A small mark <img src="../images/mark.gif" alt="a mark" width="12" height="12"/> can stand in a line of text.</p>
<div class="figure"><img src="../images/grey.jpg" alt="A grey photograph" style="width: 50%"/></div>
<p><img src="../images/photo.webp" alt="A photograph in a format that is not read"/></p>
<p><img src="../images/gone.png" alt="A picture the book does not hold"/></p>
<p><img src="../images/diagram.svg" alt="A diagram"/></p>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40" width="200"><rect width="100" height="40" fill="#cccccc"/><text x="10" y="25">drawn</text></svg>
<p>A formula: <math xmlns="http://www.w3.org/1998/Math/MathML"><mi>a</mi><mo>+</mo><mi>b</mi><mo>=</mo><mi>c</mi></math> in a line.</p>
<audio src="../audio/birds.mp3" controls="controls"></audio>
<p>The last paragraph of the chapter.</p>""",
)

CHAPTER_5 = page(
    "What the Style Sheets Say",
    """<h1 id="styles">Chapter Five<br/>What the Style Sheets Say</h1>
<p class="center">Centred.</p>
<p class="right">To the right.</p>
<p class="left">To the left, with a ragged right edge, however long this paragraph grows and however many lines it takes on the page it is set on.</p>
<p class="upper">Written in small letters, shown in capitals.</p>
<p><span class="big">Large</span>, <span class="tiny">tiny</span>, <span style="font-size: 150%">one and a half</span>, <span class="italic">italic by a class</span>, <span class="bold">bold by a class</span>, <span class="underline">underlined</span>, <span class="strike">struck out</span>, <span class="mono">monospaced</span>, <span class="sans">sans serif</span>.</p>
<p class="hidden">This sentence is not shown.</p>
<p style="visibility: hidden">Nor is this one.</p>
<p><span epub:type="pagebreak" id="page12" title="12">12</span>Text after the mark of a printed page.</p>
<p class="hanging">A paragraph whose first line stands out to the left of the others, which are moved in, as the entries of a list of books are set.</p>
<div class="indented"><p class="first">Moved in from the left by a margin.</p></div>
<div class="newpage"><h2 id="newpage">On a new page</h2><p class="first">This section asked for a page of its own.</p></div>""",
)

NAVIGATION = page(
    "Contents",
    """<nav epub:type="toc" id="toc"><h1>Contents</h1>
<ol><li><a href="ch1.xhtml">Chapter One: Plain Text</a><ol><li><a href="ch1.xhtml#section">A section</a></li></ol></li>
<li><a href="ch2.xhtml">Chapter Two: Lists and Tables</a></li><li><a href="ch3.xhtml">Chapter Three: Lines That Stay</a></li>
<li><a href="ch4.xhtml">Chapter Four: Pictures</a></li><li><a href="ch5.xhtml">Chapter Five: What the Style Sheets Say</a></li></ol></nav>""",
)


def sampler(target: Path) -> None:
    items = [
        ("cover-image", "images/cover.jpg", "image/jpeg", "cover-image"),
        ("css", "styles/book.css", "text/css", ""),
        ("cover", "text/cover.xhtml", "application/xhtml+xml", "svg"),
        ("nav", "text/nav.xhtml", "application/xhtml+xml", "nav"),
        *[(f"ch{number}", f"text/ch{number}.xhtml", "application/xhtml+xml", "") for number in range(1, 6)],
        ("plate", "images/plate.png", "image/png", ""),
        ("grey", "images/grey.jpg", "image/jpeg", ""),
        ("mark", "images/mark.gif", "image/gif", ""),
        ("photo", "images/photo.webp", "image/webp", ""),
        ("diagram", "images/diagram.svg", "image/svg+xml", ""),
    ]
    archive(
        target,
        [
            ("META-INF/container.xml", CONTAINER.format(path="OEBPS/book.opf")),
            ("OEBPS/book.opf", package("A Sampler of Pages", "Paperloom Samples", "en", items, ["cover", "ch1", "ch2", "ch3", "ch4", "ch5", "nav"])),
            ("OEBPS/styles/book.css", SHEET),
            ("OEBPS/text/cover.xhtml", COVER),
            ("OEBPS/text/nav.xhtml", NAVIGATION),
            ("OEBPS/text/ch1.xhtml", CHAPTER_1),
            ("OEBPS/text/ch2.xhtml", CHAPTER_2),
            ("OEBPS/text/ch3.xhtml", CHAPTER_3),
            ("OEBPS/text/ch4.xhtml", CHAPTER_4),
            ("OEBPS/text/ch5.xhtml", CHAPTER_5),
            ("OEBPS/images/cover.jpg", cover_picture()),
            ("OEBPS/images/plate.png", plate_picture()),
            ("OEBPS/images/grey.jpg", grey_picture()),
            ("OEBPS/images/mark.gif", mark_picture()),
            ("OEBPS/images/photo.webp", other_picture()),
            ("OEBPS/images/diagram.svg", DIAGRAM),
        ],
    )


# --------------------------------------------------------------------------- the older format

OLDER_HEAD = '<?xml version="1.0" encoding="{encoding}"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">\n'


def older_page(title: str, body: str, encoding: str = "utf-8") -> str:
    style = "<style type=\"text/css\">\n/*<![CDATA[*/\nh2 { text-align: center; }\np.note { font-style: italic; margin-left: 2em; }\n/*]]>*/\n</style>"
    return f"{OLDER_HEAD.format(encoding=encoding)}<head><title>{title}</title>{style}</head>\n<body>\n{body}\n</body>\n</html>\n"


def older(target: Path) -> None:
    first = older_page("The Well", "<h2>I. The Well</h2>\n<p>The well stood at the caf&eacute; by the road&nbsp;&mdash; nobody knew who had dug it&hellip;</p>\n<p class=\"note\">A paragraph the chapter styles itself.</p>")
    second = older_page("The Road", "<h2>II. The Road</h2>\n<p>This chapter is stored in two bytes a letter: Z\u00fcrich, \u0141\u00f3d\u017a, \u039b\u03cc\u03b3\u03bf\u03c2.</p>", "utf-16")
    third = older_page("The Gate", "<h2>III. The Gate</h2>\n<p>The book names this chapter in other capitals than its file has.</p>\n<p>See the <a href=\"Notes.xhtml#n1\">note</a>.</p>")
    notes = older_page("Notes", "<h2>Notes</h2>\n<p id=\"n1\">A note that stands outside the reading order.</p>")
    ncx = """<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:paperloom:sample:three-chapters"/></head>
<docTitle><text>Three Chapters</text></docTitle>
<navMap><navPoint id="n1" playOrder="1"><navLabel><text>I. The Well</text></navLabel><content src="Text/Chapter%201.xhtml"/></navPoint>
<navPoint id="n2" playOrder="2"><navLabel><text>II. The Road</text></navLabel><content src="Text/Chapter2.xhtml"/></navPoint>
<navPoint id="n3" playOrder="3"><navLabel><text>III. The Gate</text></navLabel><content src="Text/chapter3.xhtml"/></navPoint></navMap></ncx>
"""
    items = [
        ("ncx", "toc.ncx", "application/x-dtbncx+xml", ""),
        ("c1", "Text/Chapter%201.xhtml", "application/xhtml+xml", ""),
        ("c2", "Text/Chapter2.xhtml", "application/xhtml+xml", ""),
        ("c3", "Text/chapter3.xhtml", "application/xhtml+xml", ""),
        ("notes", "Text/Notes.xhtml", "application/xhtml+xml", ""),
    ]
    archive(
        target,
        [
            ("META-INF/container.xml", CONTAINER.format(path="content.opf")),
            ("content.opf", package("Three Chapters", "A. N. Other", "en-GB", items, ["c1", "c2", "c3", "notes!"], version="2.0", spine_attributes=' toc="ncx"')),
            ("toc.ncx", ncx),
            ("Text/Chapter 1.xhtml", first),
            ("Text/Chapter2.xhtml", b"\xff\xfe" + second.encode("utf-16-le")),
            ("Text/Chapter3.xhtml", third),
            ("Text/Notes.xhtml", notes),
        ],
    )


# --------------------------------------------------------------------------- the small ones


def simple(target: Path, title: str, language: str, chapters: list[str], extra_files: list[tuple[str, bytes | str]] = [], sheet: str | None = None, stored: tuple[str, ...] = ()) -> None:
    items = [(f"c{number}", f"c{number}.xhtml", "application/xhtml+xml", "") for number in range(1, len(chapters) + 1)]
    if sheet is not None:
        items.append(("css", "book.css", "text/css", ""))
    files: list[tuple[str, bytes | str]] = [
        ("META-INF/container.xml", CONTAINER.format(path="OEBPS/book.opf")),
        ("OEBPS/book.opf", package(title, "Paperloom Samples", language, items, [identifier for identifier, _, _, _ in items if identifier != "css"])),
    ]
    for number, body in enumerate(chapters, start=1):
        files.append((f"OEBPS/c{number}.xhtml", page(title, body, "book.css" if sheet is not None else None).replace('lang="en" xml:lang="en"', f'lang="{language}" xml:lang="{language}"')))
    if sheet is not None:
        files.append(("OEBPS/book.css", sheet))
    archive(target, [*files, *extra_files], stored)


def east_asian(target: Path) -> None:
    simple(
        target,
        "\u5ead\u306e\u672c",
        "ja",
        [
            "<h1>\u7b2c\u4e00\u7ae0\u3000\u5ead</h1>\n<p>\u5ead\u306b\u306f\u4e8c\u7fbd\u306e\u9d8f\u304c\u3044\u308b\u3002\n\u6625\u306b\u306a\u308b\u3068\u82b1\u304c\u54b2\u304f\u3002\n<ruby>\u6f22\u5b57<rt>\u304b\u3093\u3058</rt></ruby>\u306b\u306f\u8aad\u307f\u304c\u4ed8\u304f\u3002</p>\n<p>Latin words stand between: garden, \u5ead, jardin.</p>",
            "<h1>\u7b2c\u4e8c\u7ae0\u3000\u82b1\u56ed</h1>\n<p>\u82b1\u56ed\u91cc\u6709\u4e24\u53ea\u9e21\u3002\n\u6625\u5929\u6765\u4e86\uff0c\u82b1\u5f00\u4e86\u3002\n\u8fd9\u662f\u4e00\u672c\u5173\u4e8e\u82b1\u56ed\u7684\u4e66\u3002</p>",
        ],
    )


def unmarked(target: Path) -> None:
    sheet = "p.title { font-size: 1.5em; text-align: center; font-weight: bold; margin: 2em 0 1em; }\np { margin: 0 0 0.5em; }\n"
    simple(
        target,
        "No Headings",
        "en",
        ['<p class="title">The First Part</p>\n<p>This book writes its titles as paragraphs that only look like headings.</p>', '<p class="title">The Second Part</p>\n<p>So the PDF of it has no bookmarks.</p>'],
        sheet=sheet,
    )


def fonts_hidden(target: Path) -> None:
    encryption = """<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><enc:CipherData><enc:CipherReference URI="OEBPS/fonts/sampler.otf"/></enc:CipherData></enc:EncryptedData>
</encryption>
"""
    sheet = '@font-face { font-family: "Hidden"; src: url("fonts/sampler.otf"); }\nbody { font-family: "Hidden", serif; }\n'
    simple(
        target,
        "A Font of Its Own",
        "en",
        ["<h1>A Font of Its Own</h1>\n<p>This book brings a font and hides it from other programs. Its text can be read like that of any book.</p>"],
        extra_files=[("META-INF/encryption.xml", encryption), ("OEBPS/fonts/sampler.otf", bytes((index * 37 + 11) % 256 for index in range(2048)))],
        sheet=sheet,
    )


def protected(target: Path) -> None:
    encryption = """<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><ds:KeyInfo><ds:RetrievalMethod URI="#key"/></ds:KeyInfo><enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData>
</encryption>
"""
    items = [("c1", "c1.xhtml", "application/xhtml+xml", "")]
    archive(
        target,
        [
            ("META-INF/container.xml", CONTAINER.format(path="OEBPS/book.opf")),
            ("META-INF/encryption.xml", encryption),
            ("META-INF/rights.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<rights xmlns="http://ns.adobe.com/adept"><licenseToken/></rights>\n'),
            ("OEBPS/book.opf", package("Locked", "Paperloom Samples", "en", items, ["c1"])),
            ("OEBPS/c1.xhtml", bytes((index * 73 + 29) % 256 for index in range(4096))),
        ],
    )


def damaged(target: Path) -> None:
    body = "<h1>One Chapter</h1>\n<p>" + "A sentence of a chapter that is stored as it is. " * 20 + "</p>"
    simple(target, "Damaged", "en", [body], stored=("OEBPS/c1.xhtml",))
    data = bytearray(target.read_bytes())
    # One letter of the chapter is changed; what the archive says of the chapter stays as it was.
    at = data.find(b"A sentence of a chapter")
    assert at > 0
    data[at + 2] ^= 0x01
    target.write_bytes(bytes(data))
    with zipfile.ZipFile(target) as book:
        assert book.testzip() == "OEBPS/c1.xhtml"


def chapter_gone(target: Path) -> None:
    items = [("c1", "c1.xhtml", "application/xhtml+xml", ""), ("c2", "c2.xhtml", "application/xhtml+xml", "")]
    archive(
        target,
        [
            ("META-INF/container.xml", CONTAINER.format(path="OEBPS/book.opf")),
            ("OEBPS/book.opf", package("A Chapter Short", "Paperloom Samples", "en", items, ["c1", "c2"])),
            ("OEBPS/c1.xhtml", page("One", "<h1>One</h1>\n<p>The first chapter is here.</p>", None)),
        ],
    )


def empty(target: Path) -> None:
    simple(target, "Nothing", "en", ['<div class="blank"><p></p>\n<p>   </p></div>'])


def without_list(target: Path) -> None:
    archive(target, [("OEBPS/c1.xhtml", page("One", "<p>An archive with a chapter in it, and nothing that says so.</p>", None))])


BOOKS = {
    "book-sampler.epub": sampler,
    "book-older.epub": older,
    "book-east-asian.epub": east_asian,
    "book-unmarked.epub": unmarked,
    "book-fonts-hidden.epub": fonts_hidden,
    "book-protected.epub": protected,
    "book-damaged.epub": damaged,
    "book-chapter-gone.epub": chapter_gone,
    "book-empty.epub": empty,
    "book-without-list.epub": without_list,
}


def main() -> None:
    arguments = sys.argv[1:]
    if not arguments:
        raise SystemExit(__doc__)
    folder = Path(arguments[0])
    folder.mkdir(parents=True, exist_ok=True)
    only = set(arguments[arguments.index("--only") + 1 :]) if "--only" in arguments else None
    for name, write in BOOKS.items():
        if only is not None and name not in only:
            continue
        write(folder / name)
        data = (folder / name).read_bytes()
        print(f"{name}  {len(data)} bytes  crc {zlib.crc32(data):08x}")


if __name__ == "__main__":
    main()
