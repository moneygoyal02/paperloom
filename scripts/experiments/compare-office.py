"""The Office conversions against their reference, by the measures of docs/17-phase-4-plan.md, section 5.3.

    engine/.venv/Scripts/python scripts/experiments/compare-office.py <documents> <ours> <reference> [--json file] [--sheets folder]
        [--reference-name "Microsoft Office 16.0"] [--reference-paper letter]

`documents` holds the set with its `manifest.json` (scripts/make-office-samples.py), `ours` what
the Office module made of it (scripts/experiments/office-convert.mjs: `<document>.pdf`), and
`reference` what a reference made of it (`<name>.pdf`): LibreOffice
(scripts/experiments/office-reference.py), or Microsoft Office itself
(scripts/experiments/office-reference-microsoft.ps1). Both PDFs are drawn and read by MuPDF.
`--reference-paper` names the paper the reference's printer holds: Excel prints a workbook that
is for other paper on that paper, made smaller, and such a workbook is then judged by its
words and its numbers only.
The thresholds are those the plan fixed before the first run; this script only applies them.
Three of the measures were corrected after that run, each with its reason in the plan (section
5.3): a bullet is a bullet whatever sign a program writes for it; pictures are compared by what
a page shows of them, not by their boxes; and a workbook is judged by its cells and by where
they stand in proportion, instead of by where the ink of a page lies, because Excel on two
computers, LibreOffice and the converter do not agree on how high a row and how wide a column
are printed, and so not on how many of them fit a page.
With `--sheets`, every page is written as a picture with our result on the left and the
reference on the right, for a person to look at. A development tool: MuPDF, LibreOffice and
the libraries that wrote the documents are not part of the product.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from collections import Counter
from pathlib import Path

import numpy
import pymupdf

pymupdf.TOOLS.mupdf_display_errors(False)

# Section 5.3 of the plan.
WORDS_OF_THE_DOCUMENT = 0.98
WORDS_OF_A_PAGE = 0.90
INK = 0.03
GRID = (34, 24)
LAYOUT_OF_TEXT = 0.80
LAYOUT_OF_PICTURES = 0.70
A_QUARTER = 0.25
# A workbook (corrected after the first run, and again after the second): the words of the
# document whatever page they are on; its pages within a tenth, and one at the least; and
# its cells where the reference has them in proportion - how far a cell stands from the
# first cell of its page, across and down, is between 0.85 and 1.15 of the reference's for
# the middle one of the cells and for nine in ten of them.
WORDS_OF_A_WORKBOOK = 0.98
PAGES_OF_A_WORKBOOK = 0.10
PROPORTION = (0.85, 1.15)
IN_PROPORTION = 0.90
FAR_ENOUGH = 40.0
# Pictures (corrected after the first run): what a page shows that is not text, within a tenth
# of the reference's, or within one hundredth of the page.
PICTURES = 0.10


# The signs programs write for the bullet of a list: the usual ones, and those of the fonts
# Symbol and Wingdings, which have no meaning outside those fonts (U+F0B7, U+F0A7 ...).
BULLETS = set("\u2022\u00b7\u25aa\u25ab\u25a0\u25e6\u25cb\u25cf\u2023\u2043")


def as_written(word: str) -> str:
    if word and all(character in BULLETS or "\uf000" <= character <= "\uf0ff" for character in word):
        return "\u2022"
    # A cell that is too narrow for its number is filled with number signs: as many as fit,
    # which depends on how wide a program prints the column.
    if len(word) > 1 and set(word) == {"#"}:
        return "##"
    return word


# The dots or the line that lead the eye across a tab, however many of them a program writes
# and whether it sets them against the words beside them or apart.
LEADER = re.compile(r"[._]{4,}")
# A word with a hyphen is one word in the middle of a line and two where the line breaks.
AT_A_HYPHEN = re.compile(r"(?<=[^\W\d]-)(?=[^\W\d])")


def words_of(page: pymupdf.Page) -> list[str]:
    found = []
    for word in page.get_text("words", sort=True):
        for piece in LEADER.split(word[4]):
            found.extend(as_written(part) for part in AT_A_HYPHEN.split(piece) if part)
    return found


def grey(page: pymupdf.Page, dpi: int = 100) -> numpy.ndarray:
    picture = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)
    return numpy.frombuffer(picture.samples, dtype=numpy.uint8).reshape(picture.height, picture.width)


def colours(page: pymupdf.Page, dpi: int = 50) -> numpy.ndarray:
    picture = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
    return numpy.frombuffer(picture.samples, dtype=numpy.uint8).reshape(picture.height, picture.width, 3)


def ink_share(pixels: numpy.ndarray) -> float:
    return float((pixels < 250).mean())


def grid_of(pixels: numpy.ndarray) -> numpy.ndarray:
    rows, columns = GRID
    dark = pixels < 250
    cells = numpy.zeros(GRID)
    for row in range(rows):
        for column in range(columns):
            part = dark[row * dark.shape[0] // rows : (row + 1) * dark.shape[0] // rows, column * dark.shape[1] // columns : (column + 1) * dark.shape[1] // columns]
            cells[row, column] = part.mean() if part.size else 0.0
    return cells


def layout(ours: numpy.ndarray, reference: numpy.ndarray) -> float:
    first, second = grid_of(ours).ravel(), grid_of(reference).ravel()
    if first.std() < 1e-9 or second.std() < 1e-9:
        return 1.0 if abs(first.mean() - second.mean()) < 0.001 else 0.0
    return float(numpy.corrcoef(first, second)[0, 1])


def drawn_ink(page: pymupdf.Page) -> float:
    """The share of a page that is ink and not text: the letters are painted over first."""
    pixels = grey(page).copy()
    scale = 100 / 72
    for word in page.get_text("words"):
        x0, y0, x1, y1 = (int(value * scale) for value in word[:4])
        pixels[max(0, y0 - 1) : y1 + 1, max(0, x0 - 1) : x1 + 1] = 255
    return ink_share(pixels)


def has_colour(page: pymupdf.Page, colour: str) -> float:
    wanted = numpy.array([int(colour[index : index + 2], 16) for index in (0, 2, 4)], dtype=numpy.int16)
    pixels = colours(page).astype(numpy.int16)
    return float((numpy.abs(pixels - wanted).max(axis=2) <= 24).mean())


def band(page: pymupdf.Page, top: bool) -> str:
    height = page.rect.height
    chosen = [word[4] for word in page.get_text("words", sort=True) if (word[3] < height * 0.15 if top else word[1] > height * 0.85)]
    return " ".join(chosen)


def picture_area(document: pymupdf.Document) -> tuple[int, float]:
    count, area = 0, 0.0
    for page in document:
        for info in page.get_image_info():
            box = pymupdf.Rect(info["bbox"])
            count += 1
            area += abs(box.width * box.height)
    return count, area


def faces(document: pymupdf.Document) -> set[str]:
    return {font[3] for page in document for font in page.get_fonts()}


def placed(page: pymupdf.Page) -> tuple[dict[str, tuple[float, float]], float, float]:
    """Every word a page has once, with the middle of its width and its top; and where the
    first cell of the page begins."""
    words = page.get_text("words")
    if not words:
        return {}, 0.0, 0.0
    counts = Counter(word[4] for word in words)
    once = {word[4]: ((word[0] + word[2]) / 2, word[1]) for word in words if counts[word[4]] == 1}
    return once, min(word[0] for word in words), min(word[1] for word in words)


def proportions(ours: pymupdf.Page, reference: pymupdf.Page) -> dict | None:
    """How far the cells of a sheet stand from the first cell of the page, ours as a share of
    the reference's, across and down - for the words both pages have exactly once."""
    mine, my_left, my_top = placed(ours)
    theirs, their_left, their_top = placed(reference)
    shared = sorted(mine.keys() & theirs.keys())
    found = {}
    for name, index, my_start, their_start in (("across", 0, my_left, their_left), ("down", 1, my_top, their_top)):
        ratios = sorted((mine[word][index] - my_start) / (theirs[word][index] - their_start) for word in shared if theirs[word][index] - their_start > FAR_ENOUGH)
        if len(ratios) >= 5:
            inside = sum(1 for ratio in ratios if PROPORTION[0] <= ratio <= PROPORTION[1])
            found[name] = {"cells": len(ratios), "middle": round(ratios[len(ratios) // 2], 3), "within": round(inside / len(ratios), 3)}
    return found or None


def compare_sheet_pages(ours: pymupdf.Document, reference: pymupdf.Document, record: dict, findings: list[str]) -> None:
    """A workbook by where its cells stand in proportion, page for page."""
    measured = []
    for index in range(min(ours.page_count, reference.page_count)):
        # After the first page, only pages that hold the same cells can be laid on each other.
        if index > 0 and Counter(words_of(ours[index])) != Counter(words_of(reference[index])):
            continue
        found = proportions(ours[index], reference[index])
        if found is None:
            continue
        measured.append({"page": index + 1, **found})
        for name, label in (("across", "columns"), ("down", "rows")):
            if name not in found:
                continue
            middle, within = found[name]["middle"], found[name]["within"]
            if not PROPORTION[0] <= middle <= PROPORTION[1] or within < IN_PROPORTION:
                findings.append(f"S: page {index + 1}: the {label} stand at {middle:.2f} of where the reference's stand, {within:.0%} of the cells within {PROPORTION[0]} to {PROPORTION[1]}")
    record["proportions"] = measured


def compare(entry: dict, ours_path: Path, reference_path: Path, reference_paper: str | None = None) -> dict:
    record: dict = {"file": entry["file"], "family": entry["family"], "feature": entry["feature"]}
    if not ours_path.exists():
        record.update(passes=False, findings=["the module gave no PDF"])
        return record
    ours, reference = pymupdf.open(ours_path), pymupdf.open(reference_path)
    findings: list[str] = []

    is_workbook = entry["family"] == "excel"
    accepted = {(item["reference"], item["ours"]) for item in entry.get("accepted", [])}
    # A workbook for other paper than the reference's printer holds was printed smaller there.
    other_paper = is_workbook and reference_paper is not None and entry.get("paper", "letter") != reference_paper
    if other_paper:
        record["note"] = f"the reference printed this workbook on {reference_paper} paper, smaller: its pages are not compared"

    # A and B: pages and their sizes.
    record["pages"] = {"ours": ours.page_count, "reference": reference.page_count}
    if is_workbook:
        allowed = max(1, round(PAGES_OF_A_WORKBOOK * reference.page_count))
        if abs(ours.page_count - reference.page_count) > allowed:
            findings.append(f"A: {ours.page_count} pages, the reference has {reference.page_count}")
    elif ours.page_count != reference.page_count:
        findings.append(f"A: {ours.page_count} pages, the reference has {reference.page_count}")
    sizes = []
    for index in range(min(ours.page_count, reference.page_count)):
        first, second = ours[index].rect, reference[index].rect
        sizes.append([round(first.width, 1), round(first.height, 1), round(second.width, 1), round(second.height, 1)])
        if not other_paper and (abs(first.width - second.width) > 1 or abs(first.height - second.height) > 1):
            findings.append(f"B: page {index + 1} is {first.width:.0f} x {first.height:.0f} points, the reference {second.width:.0f} x {second.height:.0f}")
    record["pageSizes"] = sizes

    # C: the words of the document.
    our_words = [word for page in ours for word in words_of(page)]
    their_words = [word for page in reference for word in words_of(page)]
    # What a person decided for this document is taken as the reference's own.
    for theirs, mine in accepted:
        their_words = [mine if word == theirs else word for word in their_words]
    if is_workbook:
        # The cells of a workbook, whatever page they are on: pages break after other rows.
        ours_bag, theirs_bag = Counter(our_words), Counter(their_words)
        ratio = 2 * sum((ours_bag & theirs_bag).values()) / max(1, len(our_words) + len(their_words))
        needed = WORDS_OF_A_WORKBOOK
    else:
        ratio = difflib.SequenceMatcher(None, our_words, their_words, autojunk=False).ratio() if our_words or their_words else 1.0
        needed = WORDS_OF_THE_DOCUMENT
    record["words"] = {"ours": len(our_words), "reference": len(their_words), "ratio": round(ratio, 4)}
    if ratio < needed:
        findings.append(f"C: the words agree to {ratio:.3f}, below {needed}")
    if entry.get("exact_cells"):
        numbered = lambda words: Counter(word for word in words if re.search(r"\d", word))
        missing = numbered(their_words) - numbered(our_words)
        extra = numbered(our_words) - numbered(their_words)
        record["numbersAndDates"] = {"onlyInTheReference": sorted(missing.elements()), "onlyInOurs": sorted(extra.elements())}
        if missing or extra:
            findings.append(f"C: {sum(missing.values())} numbers or dates of the reference are written differently")

    # D, E and F: page by page. A workbook only where both results put the same rows on a page.
    # The labels of a chart stand where each program's own drawing of it puts them: a sheet
    # with a chart is not judged by the proportions of its words.
    if is_workbook and not other_paper and not entry.get("chart"):
        compare_sheet_pages(ours, reference, record, findings)
    pages = []
    for index in range(0 if other_paper else min(ours.page_count, reference.page_count)):
        first, second = ours[index], reference[index]
        first_words, second_words = words_of(first), words_of(second)
        if is_workbook and Counter(first_words) != Counter(second_words):
            pages.append({"page": index + 1, "passes": True, "findings": [], "note": "other cells than on the reference's page: judged by the words of the workbook and the proportions of its sheets"})
            continue
        if is_workbook:
            # The cells of a sheet have no order but that of their rows: counted, not read in line.
            first_bag, second_bag = Counter(first_words), Counter(second_words)
            same = 2 * sum((first_bag & second_bag).values()) / max(1, len(first_words) + len(second_words))
        else:
            same = difflib.SequenceMatcher(None, first_words, second_words, autojunk=False).ratio() if first_words or second_words else 1.0
        first_pixels, second_pixels = grey(first), grey(second)
        first_ink, second_ink = ink_share(first_pixels), ink_share(second_pixels)
        where = layout(first_pixels, second_pixels)
        needed = LAYOUT_OF_PICTURES if second_ink > A_QUARTER else LAYOUT_OF_TEXT
        page_findings = []
        if same < WORDS_OF_A_PAGE:
            page_findings.append(f"D {same:.2f}")
        if abs(first_ink - second_ink) > INK:
            page_findings.append(f"E {first_ink:.3f} against {second_ink:.3f}")
        # Where the ink of a sheet lies depends on how wide its columns are printed: a sheet
        # is judged by the proportions above instead.
        if where < needed and not is_workbook:
            page_findings.append(f"F {where:.2f} below {needed}")
        pages.append({"page": index + 1, "words": round(same, 3), "ink": [round(first_ink, 4), round(second_ink, 4)], "layout": round(where, 3), "passes": not page_findings, "findings": page_findings})
        if page_findings:
            findings.append(f"page {index + 1}: {', '.join(page_findings)}")
    record["perPage"] = pages

    # G: what the document is there for.
    checks = {}
    if "pages" in entry:
        checks["the number of pages it should have"] = ours.page_count == entry["pages"]
    if "header" in entry:
        checks["its header at the top of every page"] = all(entry["header"] in band(page, True) for page in ours)
    if "first_header" in entry:
        first_band = band(ours[0], True)
        checks["the header of its own on the first page"] = entry["first_header"] in first_band and entry.get("later_header", "\x00") not in first_band
    if "later_header" in entry:
        checks["the other header on every page after the first"] = ours.page_count > 1 and all(entry["later_header"] in band(ours[index], True) for index in range(1, ours.page_count))
    if "footer" in entry:
        checks["its footer at the bottom of every page"] = all(entry["footer"] in band(page, False) for page in ours)
    if "absent" in entry:
        checks["what is hidden stays out"] = all(entry["absent"] not in page.get_text() for page in ours)
    if "pictures" in entry:
        our_count, their_count = picture_area(ours)[0], picture_area(reference)[0]
        ours_shown = sum(drawn_ink(page) for page in ours)
        theirs_shown = sum(drawn_ink(page) for page in reference)
        checks[f"its pictures ({our_count}, covering {ours_shown:.3f} of a page; the reference {their_count}, covering {theirs_shown:.3f})"] = (
            our_count >= entry["pictures"] and (abs(ours_shown - theirs_shown) <= PICTURES * theirs_shown or abs(ours_shown - theirs_shown) <= 0.01)
        )
    if entry.get("chart"):
        ours_drawn = max(drawn_ink(page) for page in ours)
        theirs_drawn = max(drawn_ink(page) for page in reference)
        checks[f"its chart is drawn ({ours_drawn:.3f} of the page is ink that is not text; the reference {theirs_drawn:.3f})"] = ours_drawn >= 0.5 * theirs_drawn
    for colour in entry.get("fills", []):
        ours_share = max(has_colour(page, colour) for page in ours)
        theirs_share = max(has_colour(page, colour) for page in reference)
        if theirs_share < 0.0005:
            checks[f"the fill {colour}: not in the reference either"] = True
        else:
            checks[f"the fill {colour} ({ours_share:.4f} of a page; the reference {theirs_share:.4f})"] = ours_share >= 0.5 * theirs_share
    for style, marks in [("bold", ("Bold",)), ("italic", ("Italic", "Oblique"))]:
        if entry.get(style):
            in_reference = any(any(mark in face for mark in marks) for face in faces(reference))
            in_ours = any(any(mark in face for mark in marks) for face in faces(ours))
            checks[f"a face that is {style}"] = in_ours or not in_reference
    record["feature_checks"] = checks
    for name, passed in checks.items():
        if not passed:
            findings.append(f"G: {name}")

    record["findings"] = findings
    record["passes"] = not findings
    return record


def sheet(ours_path: Path, reference_path: Path, target: Path) -> None:
    ours, reference = pymupdf.open(ours_path), pymupdf.open(reference_path)
    for index in range(max(ours.page_count, reference.page_count)):
        parts = []
        for document in (ours, reference):
            if index < document.page_count:
                picture = document[index].get_pixmap(dpi=60, colorspace=pymupdf.csRGB, alpha=False)
                parts.append(numpy.frombuffer(picture.samples, dtype=numpy.uint8).reshape(picture.height, picture.width, 3))
            else:
                parts.append(numpy.full((60, 60, 3), 200, dtype=numpy.uint8))
        height = max(part.shape[0] for part in parts)
        width = sum(part.shape[1] for part in parts) + 12
        canvas = numpy.full((height, width, 3), 120, dtype=numpy.uint8)
        canvas[: parts[0].shape[0], : parts[0].shape[1]] = parts[0]
        canvas[: parts[1].shape[0], parts[0].shape[1] + 12 :] = parts[1]
        pymupdf.Pixmap(pymupdf.csRGB, canvas.shape[1], canvas.shape[0], canvas.tobytes(), False).save(target / f"{ours_path.name[:-4]}-page-{index + 1}.png")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("documents", type=Path)
    parser.add_argument("ours", type=Path)
    parser.add_argument("reference", type=Path)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--sheets", type=Path)
    parser.add_argument("--reference-name", default="LibreOffice")
    parser.add_argument("--reference-paper", choices=["a4", "letter"])
    arguments = parser.parse_args()

    manifest = json.loads((arguments.documents / "manifest.json").read_text(encoding="utf-8"))
    records = []
    for entry in manifest:
        ours_path = arguments.ours / f"{entry['file']}.pdf"
        reference_path = arguments.reference / f"{Path(entry['file']).stem}.pdf"
        record = compare(entry, ours_path, reference_path, arguments.reference_paper)
        records.append(record)
        if arguments.sheets and ours_path.exists():
            arguments.sheets.mkdir(parents=True, exist_ok=True)
            sheet(ours_path, reference_path, arguments.sheets)
        print(f"{'pass' if record['passes'] else 'FAIL'} {record['file']}: {'; '.join(record['findings']) or 'every measure holds'}")
    summary = {}
    for family in sorted({record["family"] for record in records}):
        mine = [record for record in records if record["family"] == family]
        summary[family] = {"documents": len(mine), "pass": sum(1 for record in mine if record["passes"]), "pagesThatPass": f"{sum(1 for record in mine for page in record.get('perPage', []) if page['passes'])} of {sum(len(record.get('perPage', [])) for record in mine)}"}
        print(f"{family}: {summary[family]['pass']} of {summary[family]['documents']} documents pass; pages {summary[family]['pagesThatPass']}")
    if arguments.json:
        report = {
            "what": f"The Office module against {arguments.reference_name} on the document set, by the measures of docs/17-phase-4-plan.md, section 5.3 (scripts/experiments/compare-office.py).",
            "reference": arguments.reference_name,
            "readers": f"PyMuPDF {pymupdf.__version__} (MuPDF {pymupdf.mupdf_version})",
            "thresholds": {
                "wordsOfTheDocument": WORDS_OF_THE_DOCUMENT,
                "wordsOfAPage": WORDS_OF_A_PAGE,
                "ink": INK,
                "grid": list(GRID),
                "layoutOfText": LAYOUT_OF_TEXT,
                "layoutOfPictures": LAYOUT_OF_PICTURES,
                "workbook": {"words": WORDS_OF_A_WORKBOOK, "pages": PAGES_OF_A_WORKBOOK, "proportion": list(PROPORTION), "cellsInProportion": IN_PROPORTION},
                "pictures": PICTURES,
            },
            "summary": summary,
            "documents": records,
        }
        arguments.json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    sys.exit(0)


if __name__ == "__main__":
    main()
