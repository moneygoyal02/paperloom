"""Sample files for the tools that put something on pages: forms and annotations as other
programs write them.

    tests/.venv/Scripts/python scripts/make-edit-samples.py <folder> [--only name ...]

The sample files of the tests of the native program hold one form and one page of annotations,
both written by MuPDF, which gives every field and every annotation a picture of itself. Other
programs do not: a form may leave drawing its fields to the reader, an annotation may say what
it is and nothing about its look. These files are put together by hand, object by object, so
that they hold exactly that - and every kind of field a form can have.

- form-kinds.pdf            every kind of field: names in several parts, a field in cells, lines,
                            a password, a limit, boxes and buttons with states of their own, lists,
                            a field shown twice, one that is turned, one on a turned page
- form-drawn-by-reader.pdf  values without pictures (the reader is asked to draw them), and the
                            same form a second time in another form language (XFA)
- form-xfa.pdf              a form in that other language only: no field a page shows
- remarks.pdf               annotations without pictures of themselves, a hidden one, the window
                            of a note, an attached file, a link
- layers.pdf                two pages that draw one line on a layer the file shows and one on a
                            layer it keeps switched off, and a page without any layer

A development tool: pikepdf is not part of the product.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pikepdf
from pikepdf import Array, Dictionary, Name, String

A4 = (595.28, 841.89)
LETTER = (612.0, 792.0)

READ_ONLY = 1
REQUIRED = 1 << 1
MULTILINE = 1 << 12
PASSWORD = 1 << 13
NO_TOGGLE_TO_OFF = 1 << 14
RADIO = 1 << 15
PUSH_BUTTON = 1 << 16
COMBO = 1 << 17
EDITABLE = 1 << 18
COMB = 1 << 24


def new_document(sizes: list[tuple[float, float]], labels: list[list[tuple[float, float, str]]], rotations: list[int] | None = None) -> pikepdf.Pdf:
    """Pages of these sizes, each with lines of text: (left, down from the top, text)."""
    pdf = pikepdf.new()
    font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
    for index, (width, height) in enumerate(sizes):
        drawing = ["BT /F1 11 Tf"]
        for left, down, text in labels[index] if index < len(labels) else []:
            escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            drawing.append(f"1 0 0 1 {left:g} {height - down:g} Tm ({escaped}) Tj")
        drawing.append("ET")
        page = Dictionary(
            Type=Name.Page,
            MediaBox=[0, 0, width, height],
            Resources=Dictionary(Font=Dictionary(F1=font)),
            Contents=pdf.make_stream("\n".join(drawing).encode("latin-1")),
            Annots=Array(),
        )
        if rotations and rotations[index]:
            page.Rotate = rotations[index]
        pdf.pages.append(pikepdf.Page(page))
    return pdf


def rect(page: pikepdf.Page, left: float, top: float, right: float, bottom: float) -> Array:
    """A rectangle given from the top left corner of the page as it is stored."""
    height = float(page.MediaBox[3])
    return Array([left, height - bottom, right, height - top])


def widget(pdf: pikepdf.Pdf, page: pikepdf.Page, box: tuple[float, float, float, float], **entries) -> pikepdf.Object:
    made = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Widget, Rect=rect(page, *box), P=page.obj, F=4, **entries))
    page.Annots.append(made)
    return made


def button_looks(pdf: pikepdf.Pdf, state: str, round_mark: bool = False) -> Dictionary:
    """The two pictures of a check box or radio button: off, and on under the name of its state."""
    frame = b"0.5 w 0 G 0.5 0.5 13 13 re S"
    mark = b" 0 g 7 7 m 7 9.5 l 9.5 9.5 l 9.5 4.5 l 4.5 4.5 l 4.5 9.5 l 7 9.5 l f" if round_mark else b" 0 g 3.5 3.5 7 7 re f"
    states = Dictionary()
    states[f"/{state}"] = pdf.make_stream(frame + mark, Type=Name.XObject, Subtype=Name.Form, BBox=[0, 0, 14, 14])
    states["/Off"] = pdf.make_stream(frame, Type=Name.XObject, Subtype=Name.Form, BBox=[0, 0, 14, 14])
    return Dictionary(N=states)


def form_kinds(target: Path) -> None:
    labels = [
        (72, 114, "First name"), (72, 144, "Last name"), (72, 174, "Code"), (72, 204, "Remarks"), (72, 274, "Secret"), (72, 304, "Short"),
        (72, 331, "Agree"), (72, 355, "Options"), (72, 379, "Size"), (72, 406, "Colour"), (72, 436, "City"), (72, 466, "Fruit"),
        (72, 524, "Fixed"), (72, 554, "Repeated"), (72, 594, "Signature"), (72, 664, "Size in German"),
    ]
    pdf = new_document([A4, LETTER], [labels, [(72, 80, "A page that is shown turned")]], [0, 90])
    first_page, second_page = pdf.pages[0], pdf.pages[1]
    fields = Array()

    # A name in two parts: "person.first" and "person.last".
    person = pdf.make_indirect(Dictionary(T=String("person"), Kids=Array()))
    person.Kids.append(widget(pdf, first_page, (180, 100, 380, 120), FT=Name.Tx, T=String("first"), TU=String("Given name"), Ff=REQUIRED, Parent=person))
    person.Kids.append(
        widget(
            pdf, first_page, (180, 130, 380, 150), FT=Name.Tx, T=String("last"), Q=2, DA=String("/TiBo 12 Tf 0 0 0.6 rg"), Parent=person,
            MK=Dictionary(BC=[0.4], BG=[0.95, 0.97, 1]), BS=Dictionary(W=1, S=Name.S),
        )
    )
    fields.append(person)
    # Six cells, one for every character.
    fields.append(widget(pdf, first_page, (180, 160, 300, 180), FT=Name.Tx, T=String("code"), Ff=COMB, MaxLen=6, MK=Dictionary(BC=[0]), BS=Dictionary(W=1, S=Name.S)))
    fields.append(widget(pdf, first_page, (180, 190, 420, 250), FT=Name.Tx, T=String("remarks"), Ff=MULTILINE, DA=String("/TiIt 9 Tf 0.2 g")))
    fields.append(widget(pdf, first_page, (180, 260, 380, 280), FT=Name.Tx, T=String("secret"), Ff=PASSWORD))
    fields.append(widget(pdf, first_page, (180, 290, 380, 310), FT=Name.Tx, T=String("short"), MaxLen=10))
    # A check box whose "on" has a name of its own.
    fields.append(widget(pdf, first_page, (180, 320, 194, 334), FT=Name.Btn, T=String("agree"), V=Name.Off, AS=Name.Off, AP=button_looks(pdf, "On")))
    # One check box field that two widgets show, each with its own "on".
    options = pdf.make_indirect(Dictionary(FT=Name.Btn, T=String("options"), V=Name.Off, Kids=Array()))
    for state, left in (("a", 180), ("b", 240)):
        options.Kids.append(widget(pdf, first_page, (left, 344, left + 14, 358), Parent=options, AS=Name.Off, AP=button_looks(pdf, state)))
    fields.append(options)
    # Three radio buttons; the middle one is chosen.
    size = pdf.make_indirect(Dictionary(FT=Name.Btn, Ff=RADIO | NO_TOGGLE_TO_OFF, T=String("size"), V=Name.M, Kids=Array()))
    for state, left in (("S", 180), ("M", 240), ("L", 300)):
        size.Kids.append(widget(pdf, first_page, (left, 368, left + 14, 382), Parent=size, AS=Name(f"/{state}") if state == "M" else Name.Off, AP=button_looks(pdf, state, round_mark=True)))
    fields.append(size)
    # A drop-down that stores other words than it shows, one that also takes typed text, and a list.
    stored_and_shown = Array([Array([String("r"), String("Red")]), Array([String("g"), String("Green")]), Array([String("b"), String("Blue")])])
    fields.append(widget(pdf, first_page, (180, 392, 320, 412), FT=Name.Ch, T=String("colour"), Ff=COMBO, Opt=stored_and_shown, V=String("g")))
    fields.append(widget(pdf, first_page, (180, 422, 320, 442), FT=Name.Ch, T=String("city"), Ff=COMBO | EDITABLE, Opt=Array([String("Oslo"), String("Madrid"), String("Tokyo")])))
    fruit = Array([String(name) for name in ("Apple", "Banana", "Cherry", "Damson", "Elderberry")])
    fields.append(widget(pdf, first_page, (180, 452, 320, 500), FT=Name.Ch, T=String("fruit"), Opt=fruit, V=String("Banana"), I=[1], MK=Dictionary(BC=[0.6]), BS=Dictionary(W=1, S=Name.S)))
    fields.append(widget(pdf, first_page, (180, 510, 380, 530), FT=Name.Tx, T=String("fixed"), Ff=READ_ONLY, V=String("cannot change")))
    # One field that two pages show.
    repeated = pdf.make_indirect(Dictionary(FT=Name.Tx, T=String("repeated"), Kids=Array()))
    repeated.Kids.append(widget(pdf, first_page, (180, 540, 380, 560), Parent=repeated))
    repeated.Kids.append(widget(pdf, second_page, (300, 300, 500, 320), Parent=repeated))
    fields.append(repeated)
    fields.append(widget(pdf, first_page, (180, 570, 380, 610), FT=Name.Sig, T=String("signature")))
    fields.append(widget(pdf, first_page, (180, 620, 260, 640), FT=Name.Btn, T=String("send"), Ff=PUSH_BUTTON, MK=Dictionary(CA=String("Send"), BC=[0.3], BG=[0.9])))
    # A name that is not plain ASCII.
    fields.append(widget(pdf, first_page, (180, 650, 380, 670), FT=Name.Tx, T=String("größe")))
    # A field whose text runs up the page.
    fields.append(widget(pdf, first_page, (440, 100, 460, 300), FT=Name.Tx, T=String("turned"), MK=Dictionary(R=90, BC=[0.6]), BS=Dictionary(W=1, S=Name.S)))
    # A field on a page that is shown turned.
    fields.append(widget(pdf, second_page, (100, 100, 300, 120), FT=Name.Tx, T=String("on-turned-page")))

    fonts = Dictionary(
        Helv=Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding),
        TiBo=Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name("/Times-Bold"), Encoding=Name.WinAnsiEncoding),
        TiIt=Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name("/Times-Italic"), Encoding=Name.WinAnsiEncoding),
    )
    pdf.Root.AcroForm = pdf.make_indirect(Dictionary(Fields=fields, DA=String("/Helv 0 Tf 0 g"), DR=Dictionary(Font=fonts), NeedAppearances=False))
    pdf.save(target, static_id=True)


def form_drawn_by_reader(target: Path) -> None:
    pdf = new_document([A4], [[(72, 114, "Name"), (72, 144, "Address"), (72, 211, "Member"), (72, 236, "Plan")]])
    page = pdf.pages[0]
    fields = Array()
    fields.append(widget(pdf, page, (180, 100, 420, 120), FT=Name.Tx, T=String("name"), V=String("Grace Hopper")))
    fields.append(widget(pdf, page, (180, 130, 420, 190), FT=Name.Tx, T=String("address"), Ff=MULTILINE, V=String("1 Main Street\nSpringfield")))
    fields.append(widget(pdf, page, (180, 200, 194, 214), FT=Name.Btn, T=String("member"), V=Name.Yes, AS=Name.Yes))
    plans = Array([Array([String("basic"), String("Basic")]), Array([String("pro"), String("Professional")])])
    fields.append(widget(pdf, page, (180, 224, 320, 244), FT=Name.Ch, T=String("plan"), Ff=COMBO, Opt=plans, V=String("pro")))
    second_form = pdf.make_stream(b'<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/></xdp:xdp>')
    pdf.Root.AcroForm = pdf.make_indirect(Dictionary(Fields=fields, DA=String("/Helv 11 Tf 0 g"), NeedAppearances=True, XFA=second_form))
    pdf.save(target, static_id=True)


def form_xfa(target: Path) -> None:
    pdf = new_document([A4], [[(72, 114, "Please wait... this form needs a reader that knows XFA.")]])
    second_form = pdf.make_stream(b'<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/></xdp:xdp>')
    pdf.Root.AcroForm = pdf.make_indirect(Dictionary(Fields=Array(), XFA=second_form))
    pdf.save(target, static_id=True)


def remarks(target: Path) -> None:
    lines = [(72, 100, "Quarterly revenue grew by twelve percent while costs stayed flat."), (72, 130, "The committee approved the proposal after a short discussion."), (72, 160, "A follow-up report is due in March.")]
    pdf = new_document([A4], [lines])
    page = pdf.pages[0]
    height = A4[1]

    def remark(subtype: str, box: tuple[float, float, float, float], **entries) -> pikepdf.Object:
        made = pdf.make_indirect(Dictionary(**{"Type": Name.Annot, "Subtype": Name(f"/{subtype}"), "Rect": rect(page, *box), "P": page.obj, "F": 4, **entries}))
        page.Annots.append(made)
        return made

    def corners(left: float, top: float, right: float, bottom: float) -> list[float]:
        # In the order the standard names them: lower left, lower right, upper right, upper left.
        return [left, height - bottom, right, height - bottom, right, height - top, left, height - top]

    def as_written(left: float, top: float, right: float, bottom: float) -> list[float]:
        # In the order most programs write them: upper left, upper right, lower left, lower right.
        return [left, height - top, right, height - top, left, height - bottom, right, height - bottom]

    remark("Highlight", (72, 90, 250, 104), QuadPoints=corners(72, 90, 250, 104), C=[1, 0.9, 0.2], T=String("Reviewer"))
    remark("Underline", (72, 120, 330, 134), QuadPoints=as_written(72, 120, 330, 134), C=[0.1, 0.4, 0.9])
    remark("StrikeOut", (72, 150, 200, 164), QuadPoints=as_written(72, 150, 200, 164), C=[0.9, 0.1, 0.1], CA=0.6)
    remark("Squiggly", (210, 150, 300, 164), QuadPoints=as_written(210, 150, 300, 164), C=[0, 0.6, 0.3])
    remark("Square", (72, 200, 200, 260), C=[0.8, 0, 0], IC=[1, 0.95, 0.9], BS=Dictionary(W=3))
    remark("Circle", (230, 200, 360, 260), C=[0, 0.3, 0.8], Border=[0, 0, 2])
    remark("Line", (72, 280, 300, 320), L=[80, height - 310, 290, height - 290], LE=[Name("/None"), Name.ClosedArrow], C=[0.5, 0, 0.5], BS=Dictionary(W=2))
    remark("Ink", (320, 280, 500, 330), InkList=[[330, height - 320, 380, height - 290, 430, height - 322, 490, height - 292], [400, height - 300]], C=[0, 0, 0], BS=Dictionary(W=1.5))
    # A note without its picture, and the window it opens: its look is the reader's own.
    note = remark("Text", (480, 90, 500, 110), Contents=String("A note that brings no picture"), Name=Name.Comment, C=[1, 0.8, 0])
    window = remark("Popup", (300, 60, 480, 140), Parent=note, Open=False)
    note.Popup = window
    # Hidden: not on the page for anyone who looks at it.
    remark("Square", (400, 200, 500, 260), C=[0, 0, 0], F=2, BS=Dictionary(W=1))
    # What a page cannot show: a file that is attached to it, and a place to click.
    attached = pdf.make_stream(b"An attached file.\n", Type=Name.EmbeddedFile)
    remark("FileAttachment", (72, 350, 92, 370), FS=Dictionary(Type=Name.Filespec, F=String("attached.txt"), EF=Dictionary(F=attached)), Contents=String("attached.txt"))
    remark("Link", (72, 380, 200, 394), Border=[0, 0, 0], A=Dictionary(S=Name.URI, URI=String("https://example.org/")))
    # A stamp without a picture: nothing says what it looks like.
    remark("Stamp", (300, 350, 400, 390), Name=Name.Approved)
    # One annotation that does bring its picture.
    look = pdf.make_stream(b"0.2 0.6 0.3 rg 0 0 120 24 re f 1 g BT /F1 12 Tf 8 8 Td (Checked) Tj ET", Type=Name.XObject, Subtype=Name.Form, BBox=[0, 0, 120, 24], Resources=Dictionary(Font=Dictionary(F1=page.Resources.Font.F1)))
    remark("FreeText", (72, 420, 192, 444), Contents=String("Checked"), DA=String("/Helv 12 Tf 1 g"), AP=Dictionary(N=look))
    pdf.save(target, static_id=True)


def layers(target: Path) -> None:
    """Layers, one of them switched off: what says so stands in the catalog of the file, not on its pages."""
    pdf = pikepdf.new()
    font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
    shown = pdf.make_indirect(Dictionary(Type=Name.OCG, Name=String("Final wording")))
    hidden = pdf.make_indirect(Dictionary(Type=Name.OCG, Name=String("Draft remarks")))
    for number in (1, 2, 3):
        if number < 3:
            drawing = (
                f"BT /F1 12 Tf 72 760 Td (Page {number} of the plan) Tj ET\n"
                f"/OC /Shown BDC BT /F1 12 Tf 72 720 Td (Final wording of page {number}) Tj ET EMC\n"
                f"/OC /Hidden BDC 0.8 0 0 rg BT /F1 12 Tf 72 690 Td (Draft remark on page {number}: not for release) Tj ET EMC\n"
            )
            resources = Dictionary(Font=Dictionary(F1=font), Properties=Dictionary(Shown=shown, Hidden=hidden))
        else:
            drawing = "BT /F1 12 Tf 72 760 Td (Page 3 has no layer) Tj ET\n"
            resources = Dictionary(Font=Dictionary(F1=font))
        pdf.pages.append(pikepdf.Page(Dictionary(Type=Name.Page, MediaBox=[0, 0, *A4], Resources=resources, Contents=pdf.make_stream(drawing.encode("latin-1")))))
    pdf.Root.OCProperties = Dictionary(OCGs=[shown, hidden], D=Dictionary(Name=String("As it is published"), Order=[shown, hidden], OFF=[hidden]))
    pdf.save(target, static_id=True)


WRITERS = {
    "form-kinds.pdf": form_kinds,
    "form-drawn-by-reader.pdf": form_drawn_by_reader,
    "form-xfa.pdf": form_xfa,
    "remarks.pdf": remarks,
    "layers.pdf": layers,
}


def main() -> None:
    arguments = sys.argv[1:]
    if not arguments:
        raise SystemExit(__doc__)
    folder = Path(arguments[0])
    folder.mkdir(parents=True, exist_ok=True)
    wanted = arguments[arguments.index("--only") + 1 :] if "--only" in arguments else list(WRITERS)
    for name in wanted:
        WRITERS[name](folder / name)
        print(f"{name}: {(folder / name).stat().st_size} bytes")


if __name__ == "__main__":
    main()
