"""The Office conversions against their reference, by the measures of docs/17-phase-4-plan.md, section 5.3.

    engine/.venv/Scripts/python scripts/experiments/compare-office.py <documents> <ours> <reference> [--json file] [--sheets folder]

`documents` holds the set with its `manifest.json` (scripts/make-office-samples.py), `ours` what
the Office module made of it (scripts/experiments/office-convert.mjs: `<document>.pdf`), and
`reference` what LibreOffice made of it (`<name>.pdf`). Both PDFs are drawn and read by MuPDF.
The thresholds are those the plan fixed before the first run; this script only applies them.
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


def words_of(page: pymupdf.Page) -> list[str]:
    return [word[4] for word in page.get_text("words", sort=True)]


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


def compare(entry: dict, ours_path: Path, reference_path: Path) -> dict:
    record: dict = {"file": entry["file"], "family": entry["family"], "feature": entry["feature"]}
    if not ours_path.exists():
        record.update(passes=False, findings=["the module gave no PDF"])
        return record
    ours, reference = pymupdf.open(ours_path), pymupdf.open(reference_path)
    findings: list[str] = []

    # A and B: pages and their sizes.
    record["pages"] = {"ours": ours.page_count, "reference": reference.page_count}
    if ours.page_count != reference.page_count:
        findings.append(f"A: {ours.page_count} pages, the reference has {reference.page_count}")
    sizes = []
    for index in range(min(ours.page_count, reference.page_count)):
        first, second = ours[index].rect, reference[index].rect
        sizes.append([round(first.width, 1), round(first.height, 1), round(second.width, 1), round(second.height, 1)])
        if abs(first.width - second.width) > 1 or abs(first.height - second.height) > 1:
            findings.append(f"B: page {index + 1} is {first.width:.0f} x {first.height:.0f} points, the reference {second.width:.0f} x {second.height:.0f}")
    record["pageSizes"] = sizes

    # C: the words of the document.
    our_words = [word for page in ours for word in words_of(page)]
    their_words = [word for page in reference for word in words_of(page)]
    ratio = difflib.SequenceMatcher(None, our_words, their_words, autojunk=False).ratio() if our_words or their_words else 1.0
    record["words"] = {"ours": len(our_words), "reference": len(their_words), "ratio": round(ratio, 4)}
    if ratio < WORDS_OF_THE_DOCUMENT:
        findings.append(f"C: the words agree to {ratio:.3f}, below {WORDS_OF_THE_DOCUMENT}")
    if entry.get("exact_cells"):
        numbered = lambda words: Counter(word for word in words if re.search(r"\d", word))
        missing = numbered(their_words) - numbered(our_words)
        extra = numbered(our_words) - numbered(their_words)
        record["numbersAndDates"] = {"onlyInTheReference": sorted(missing.elements()), "onlyInOurs": sorted(extra.elements())}
        if missing or extra:
            findings.append(f"C: {sum(missing.values())} numbers or dates of the reference are written differently")

    # D, E and F: page by page.
    pages = []
    for index in range(min(ours.page_count, reference.page_count)):
        first, second = ours[index], reference[index]
        first_words, second_words = words_of(first), words_of(second)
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
        if where < needed:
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
    if "footer" in entry:
        checks["its footer at the bottom of every page"] = all(entry["footer"] in band(page, False) for page in ours)
    if "absent" in entry:
        checks["what is hidden stays out"] = all(entry["absent"] not in page.get_text() for page in ours)
    if "pictures" in entry:
        (our_count, our_area), (their_count, their_area) = picture_area(ours), picture_area(reference)
        checks[f"its pictures ({our_count} with {our_area:.0f} square points; the reference {their_count} with {their_area:.0f})"] = our_count >= entry["pictures"] and their_area > 0 and abs(our_area - their_area) <= 0.10 * their_area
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
    arguments = parser.parse_args()

    manifest = json.loads((arguments.documents / "manifest.json").read_text(encoding="utf-8"))
    records = []
    for entry in manifest:
        ours_path = arguments.ours / f"{entry['file']}.pdf"
        reference_path = arguments.reference / f"{Path(entry['file']).stem}.pdf"
        record = compare(entry, ours_path, reference_path)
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
            "what": "The Office module against LibreOffice on the document set, by the measures of docs/17-phase-4-plan.md, section 5.3 (scripts/experiments/compare-office.py).",
            "readers": f"PyMuPDF {pymupdf.__version__} (MuPDF {pymupdf.mupdf_version})",
            "thresholds": {"wordsOfTheDocument": WORDS_OF_THE_DOCUMENT, "wordsOfAPage": WORDS_OF_A_PAGE, "ink": INK, "grid": list(GRID), "layoutOfText": LAYOUT_OF_TEXT, "layoutOfPictures": LAYOUT_OF_PICTURES},
            "summary": summary,
            "documents": records,
        }
        arguments.json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    sys.exit(0)


if __name__ == "__main__":
    main()
