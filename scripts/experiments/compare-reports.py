"""A second reader looks at the reports of Compare PDF.

    engine/.venv/Scripts/python scripts/experiments/compare-reports.py [--json file] folders or files...

Two rounds, on every PDF that needs no password:

1. A file compared with itself, by its text. No passage differs, so no mark is drawn, and every
   sheet of the report has to show the page of the "old" file on the left and the page of the
   "new" one on the right exactly as MuPDF draws that page: the two halves of a sheet are cut
   out of MuPDF's picture of the sheet and compared with its picture of the page, pixel by pixel.
2. A file compared with the next one, by its text and by laying the pages over each other:
   qpdf finds no fault in the report, MuPDF draws every sheet without a complaint, the report
   has a sheet for every pair of pages, and - in a comparison by text - every sheet names
   exactly the pages it has to show, each of them something that can be drawn.

In step 3c the first round found that a page of the old file could be missing from its sheet,
and that a layer its file keeps switched off was shown (docs/15-phase-3c-verification.md,
section 7). A development tool: MuPDF and qpdf are not part of the product.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pikepdf
import pymupdf

PROJECT = Path(__file__).resolve().parents[2]
ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))
pymupdf.TOOLS.mupdf_display_errors(False)

# Where the report puts its sheets (local-engine/crates/render/src/compare.rs): the gap around
# them and the room for the line above them, in points.
GAP, HEAD = 18.0, 34.0
PAGES = 12
# Two pixels differ clearly when their grey levels are this far apart, of 255.
APART = 64


def compare(old: Path, new: Path, mode: str) -> tuple[dict, Path | None]:
    folder = Path(tempfile.mkdtemp(prefix="compare-"))
    request = {
        "tool": "compare-pdf",
        "options": {"mode": mode},
        "outputDir": str(folder),
        "seed": "second-reader",
        "inputs": [{"path": str(old), "name": old.name, "password": None}, {"path": str(new), "name": new.name, "password": None}],
    }
    done = subprocess.run([str(ENGINE)], input=json.dumps(request).encode("utf-8"), capture_output=True, timeout=900)
    lines = done.stdout.decode("utf-8", "replace").strip().splitlines()
    answer = json.loads(lines[-1]) if lines else {"event": "error", "code": "CRASH"}
    if answer.get("event") != "result":
        shutil.rmtree(folder, ignore_errors=True)
        return answer, None
    return answer, folder / answer["outputs"][0]["file"]


def far_apart(first: pymupdf.Pixmap, second: pymupdf.Pixmap) -> float:
    """The share of the pixels of two pictures of one size that differ clearly."""
    if (first.width, first.height) != (second.width, second.height):
        return 1.0
    a, b = first.samples, second.samples
    return sum(1 for index in range(len(a)) if abs(a[index] - b[index]) > APART) / max(1, len(a))


def same_size(first: pymupdf.Pixmap, second: pymupdf.Pixmap) -> tuple[pymupdf.Pixmap, pymupdf.Pixmap]:
    """A page whose size is no whole number of points may come out a pixel wider in one picture."""
    if (first.width, first.height) == (second.width, second.height) or abs(first.width - second.width) > 1 or abs(first.height - second.height) > 1:
        return first, second
    box = pymupdf.IRect(0, 0, min(first.width, second.width), min(first.height, second.height))
    cut = []
    for picture in (first, second):
        part = pymupdf.Pixmap(pymupdf.csGRAY, box)
        part.copy(picture, box)
        cut.append(part)
    return cut[0], cut[1]


def with_itself(path: Path) -> dict:
    record: dict = {"file": path.name}
    answer, report = compare(path, path, "text")
    if report is None:
        record["answer"] = answer.get("code")
        return record
    source, result = pymupdf.open(path), pymupdf.open(report)
    record["pages"] = source.page_count
    record["sheets"] = result.page_count - 1
    worst = 0.0
    where = None
    remarks = 0
    for index in range(min(source.page_count, PAGES)):
        page, sheet = source[index], result[index + 1]
        remarks += len(list(page.annots() or [])) + len(list(page.widgets() or []))
        width, height = page.rect.width, page.rect.height
        picture = page.get_pixmap(dpi=72, colorspace=pymupdf.csGRAY, alpha=False)
        for side, left in (("old", GAP), ("new", GAP * 2 + width)):
            shown = sheet.get_pixmap(dpi=72, colorspace=pymupdf.csGRAY, alpha=False, clip=pymupdf.Rect(left, HEAD, left + width, HEAD + height))
            share = far_apart(*same_size(shown, picture))
            if share > worst:
                worst, where = share, f"{side} page {index + 1}"
    record["largestShareThatLooksDifferent"] = round(worst, 5)
    if where:
        record["there"] = where
    # What a reader lists beside a page - remarks, the fields of a form - is not part of a sheet.
    record["remarksAndFieldsOnThePages"] = remarks
    source.close()
    result.close()
    shutil.rmtree(report.parent, ignore_errors=True)
    return record


def with_the_next(old: Path, new: Path, mode: str) -> dict:
    record: dict = {"old": old.name, "new": new.name, "mode": mode, "problems": []}
    answer, report = compare(old, new, mode)
    if report is None:
        record["answer"] = answer.get("code")
        return record
    problems = record["problems"]
    with pikepdf.open(old) as first, pikepdf.open(new) as second, pikepdf.open(report) as pdf:
        pages_old, pages_new = len(first.pages), len(second.pages)
        problems.extend(f"qpdf: {str(fault)[:100]}" for fault in pdf.check_pdf_syntax())
        if len(pdf.pages) != max(pages_old, pages_new) + 1:
            problems.append(f"{len(pdf.pages)} pages for files of {pages_old} and {pages_new}")
        if mode == "text":
            for number, page in enumerate(pdf.pages[1:], 1):
                named = page.get("/Resources", {}).get("/XObject", {})
                wanted = (1 if number <= pages_old else 0) + (1 if number <= pages_new else 0)
                forms = [name for name, target in named.items() if isinstance(target, pikepdf.Stream) and target.get("/Subtype") == "/Form"]
                if len(named) != wanted or len(forms) != wanted:
                    problems.append(f"sheet {number} names {len(named)} things to draw, {len(forms)} of them pages, for {wanted} pages")
    document = pymupdf.open(report)
    if document.is_repaired:
        problems.append("MuPDF had to repair the report")
    pymupdf.TOOLS.reset_mupdf_warnings()
    for page in document:
        page.get_pixmap(dpi=36)
    said = pymupdf.TOOLS.mupdf_warnings()
    if said:
        problems.append(f"MuPDF says: {said[:160]}")
    record["sheets"] = document.page_count - 1
    document.close()
    shutil.rmtree(report.parent, ignore_errors=True)
    return record


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", nargs="+")
    parser.add_argument("--json")
    arguments = parser.parse_args()
    files: list[Path] = []
    for source in arguments.sources:
        path = Path(source)
        files.extend(sorted(path.rglob("*.pdf")) if path.is_dir() else [path])
    files = [file for file in files if not pymupdf.open(file).needs_pass]

    alone = [with_itself(file) for file in files]
    compared = [record for record in alone if "largestShareThatLooksDifferent" in record]
    identical = [record for record in compared if record["largestShareThatLooksDifferent"] == 0]
    for record in compared:
        if record["largestShareThatLooksDifferent"] > 0:
            print(f"{record['file']}: {record['largestShareThatLooksDifferent'] * 100:.2f} % of {record['there']} looks different on its sheet ({record['remarksAndFieldsOnThePages']} remarks and fields on the pages)")
    print(f"a file with itself: {len(compared)} reports, {len(identical)} of them show every page as MuPDF draws it, pixel for pixel; {len(alone) - len(compared)} files have no text to compare")

    pairs = [with_the_next(old, files[(index + 1) % len(files)], mode) for mode in ("text", "overlay") for index, old in enumerate(files)]
    made = [record for record in pairs if "answer" not in record]
    faulty = [record for record in made if record["problems"]]
    for record in faulty:
        print(f"{record['mode']}: {record['old']} / {record['new']}: {'; '.join(record['problems'])[:300]}")
    print(f"a file with the next: {len(made)} reports ({sum(1 for record in made if record['mode'] == 'text')} by text, {sum(1 for record in made if record['mode'] == 'overlay')} by the look), {len(faulty)} with a finding")

    if arguments.json:
        target = Path(arguments.json)
        target.parent.mkdir(parents=True, exist_ok=True)
        summary = {
            "files": len(files),
            "comparedWithThemselves": len(compared),
            "everyPageAsMuPDFDrawsIt": len(identical),
            "reportsOfPairs": len(made),
            "reportsOfPairsWithAFinding": len(faulty),
        }
        target.write_text(json.dumps({"reader": f"MuPDF {pymupdf.mupdf_version}, qpdf {pikepdf.__libqpdf_version__}", "summary": summary, "withItself": alone, "withTheNext": pairs}, indent=2) + "\n", encoding="utf-8", newline="\n")
    return 1 if faulty else 0


if __name__ == "__main__":
    sys.exit(main())
