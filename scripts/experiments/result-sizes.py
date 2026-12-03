"""Size of the results: today's server engine (Python) against the native build of the local engine (Rust).

Run from the engine folder with its virtual environment, after `cargo build --release` in local-engine.
The input is the sample files of the engine check, tests/engine/reference/files:

    cd engine
    .venv/Scripts/python.exe ../scripts/experiments/result-sizes.py      (Windows)
    .venv/bin/python ../scripts/experiments/result-sizes.py              (elsewhere)

Prints a table and writes docs/verification/phase-3c/result-sizes.json (another file can be named
as the first argument). The same pages and the same text do not mean the same size: in step 2a
this comparison found that the local engine wrote pictures that are stored without compression as
they were, and that a merge of text files came out a third larger than the server engine's
(docs/10-phase-2-verification.md, section 5.8). Both were closed; the numbers of the earlier steps
are kept in docs/verification/phase-2a/, phase-2b/, phase-3a/ and phase-3b/result-sizes.json. Since
step 3a the table also holds pages as pictures, pictures taken out of a file, and text; since
step 3b what the editor, the form filler and Flatten PDF write; since step 3c files that are made
smaller, text as pages, a PDF as a web page, comparisons and redactions. A job that one of the
engines answers with an error has the code of that answer in place of a size.
"""

import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2] / "engine"
sys.path.insert(0, str(ENGINE))
sys.path.insert(0, str(ENGINE / "tests"))

import conftest  # noqa: E402  (the test suite's runner: it calls the tool handlers as the server does)

ROOT = ENGINE.parent
SAMPLES = ROOT / "tests" / "engine" / "reference" / "files"
BINARY = ROOT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if sys.platform == "win32" else "paperloom-engine")


def python_engine(tool: str, names: list[str], options: dict, folder: Path, assets: dict | None) -> list[int] | str:
    try:
        return python_engine_sizes(tool, names, options, folder, assets)
    except Exception as error:  # noqa: BLE001 - an answer of the engine is part of the table
        return str(getattr(error, "code", type(error).__name__))


def python_engine_sizes(tool: str, names: list[str], options: dict, folder: Path, assets: dict | None) -> list[int]:
    runner = conftest.Runner(folder / "python")
    result = runner.run(tool, [SAMPLES / name for name in names], options, assets={key: SAMPLES / name for key, name in (assets or {}).items()} or None)
    return [path.stat().st_size for path in result.paths]


def rust_engine(tool: str, names: list[str], options: dict, folder: Path, assets: dict | None) -> list[int] | str:
    out = folder / "rust"
    inputs = [{"path": str(SAMPLES / name), "name": name} for name in names]
    inputs += [{"path": str(SAMPLES / name), "name": name, "role": "asset", "key": key} for key, name in (assets or {}).items()]
    payload = {"tool": tool, "options": options, "outputDir": str(out), "seed": "sizes", "inputs": inputs}
    completed = subprocess.run([str(BINARY)], input=json.dumps(payload).encode(), capture_output=True, check=False)
    answer = json.loads(completed.stdout.decode().strip().splitlines()[-1])
    if answer.get("event") != "result":
        return str(answer.get("code", answer.get("event")))
    return [entry["size"] for entry in answer["outputs"]]


PLAN = [{"source": 0, "page": 3}, {"source": 0, "page": 1}, {"source": 0, "page": 2}]

# What the tools that put something on pages are given (the same shapes as scripts/engine-check-cases.mjs).
SCRIBBLE = [[0.1 + index * 0.004, 0.5 + 0.05 * math.sin(index / 6)] for index in range(200)]
PLACED = [
    {"type": "text", "page": 1, "x": 0.2, "y": 0.42, "text": "Hello Edit\nSecond line", "fontSize": 18, "color": "#cc0000", "fontFamily": "serif", "bold": True},
    {"type": "rect", "page": 1, "x": 0.1, "y": 0.6, "w": 0.2, "h": 0.1, "stroke": "#0044cc", "fill": "#ddeeff", "strokeWidth": 2},
    {"type": "ellipse", "page": 1, "x": 0.4, "y": 0.6, "w": 0.2, "h": 0.1, "stroke": "#008800", "strokeWidth": 3, "opacity": 0.5},
    {"type": "arrow", "page": 1, "x1": 0.1, "y1": 0.8, "x2": 0.5, "y2": 0.85, "stroke": "#aa00aa", "strokeWidth": 2},
    {"type": "ink", "page": 1, "strokes": [SCRIBBLE], "color": "#111111", "strokeWidth": 2},
]
REMARKS = [
    {"type": "note", "page": 1, "x": 0.85, "y": 0.1, "text": "Check totals", "color": "#ff9800"},
    {"type": "comment", "page": 1, "x": 0.1, "y": 0.6, "w": 0.4, "h": 0.06, "text": "A typed comment that is long enough to need a second line in its box", "fontSize": 12},
    {"type": "rect", "page": 1, "x": 0.1, "y": 0.7, "w": 0.2, "h": 0.1, "stroke": "#e53935", "strokeWidth": 2},
    {"type": "arrow", "page": 1, "x1": 0.1, "y1": 0.9, "x2": 0.4, "y2": 0.85},
    {"type": "ink", "page": 2, "strokes": [SCRIBBLE], "text": "Signed off"},
]
FOUR_PICTURES = [
    {"type": "image", "page": 1, "x": 0.1, "y": 0.4, "w": 0.3, "h": 0.3, "asset": "photo"},
    {"type": "image", "page": 3, "x": 0.5, "y": 0.5, "w": 0.3, "h": 0.3, "asset": "photo", "opacity": 0.5},
    {"type": "image", "page": 3, "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2, "asset": "logo"},
    {"type": "image", "page": 2, "x": 0.1, "y": 0.6, "w": 0.4, "h": 0.3, "asset": "modern"},
    {"type": "image", "page": 2, "x": 0.55, "y": 0.1, "w": 0.4, "h": 0.16, "asset": "moving"},
]
EVERY_KIND = {
    "person.first": "Ada", "person.last": "Lovelace", "code": "AB12Z9", "remarks": "The quick brown fox jumps over the lazy dog, twice over, so that this remark has to be broken into several lines.\nA second paragraph.",
    "secret": "hunter2", "short": "ten chars!", "agree": True, "options": True, "size": "L", "colour": "Blue", "city": "Reykjavík", "fruit": "Damson", "repeated": "Shown twice",
}


def on_pages(pages: int, make) -> list[dict]:
    return [make(page) for page in range(1, pages + 1)]


# (tool, files, options, files that are used and not worked on)
JOBS = [
    ("merge-pdf", ["report.pdf", "appendix.pdf"], {}, None),
    ("merge-pdf", ["large-600-pages.pdf", "mixed-sizes.pdf"], {}, None),
    ("merge-pdf", ["large-600-pages.pdf", "large-600-pages.pdf", "large-600-pages.pdf", "large-600-pages.pdf"], {}, None),
    ("merge-pdf", ["photos.pdf", "scanned.pdf"], {}, None),
    ("split-pdf", ["large-600-pages.pdf"], {"mode": "fixed", "every": 50}, None),
    ("split-pdf", ["photos.pdf"], {"mode": "each"}, None),
    ("remove-pages", ["large-600-pages.pdf"], {"pages": "1-300"}, None),
    ("extract-pages", ["large-600-pages.pdf"], {"pages": "even"}, None),
    ("organize-pdf", ["report.pdf"], {"pages": PLAN}, None),
    ("rotate-pdf", ["large-600-pages.pdf"], {"angle": 90}, None),
    ("rotate-pdf", ["photos.pdf"], {"angle": 90}, None),
    ("add-page-numbers", ["large-600-pages.pdf"], {}, None),
    ("add-page-numbers", ["photos.pdf"], {}, None),
    ("add-watermark", ["large-600-pages.pdf"], {"type": "text", "text": "DRAFT"}, None),
    ("add-watermark", ["mixed-sizes.pdf"], {"type": "image", "scale": 25}, {"watermark": "logo.png"}),
    ("crop-pdf", ["large-600-pages.pdf"], {"mode": "margins", "left": 10, "right": 10}, None),
    ("repair-pdf", ["large-600-pages.pdf"], {}, None),
    ("repair-pdf", ["truncated.pdf"], {}, None),
    ("remove-metadata", ["scanned.pdf"], {}, None),
    ("protect-pdf", ["report.pdf"], {"password": "x"}, None),
    ("protect-pdf", ["mixed-sizes.pdf"], {"password": "x"}, None),
    ("protect-pdf", ["large-600-pages.pdf"], {"password": "x"}, None),
    ("protect-pdf", ["photos.pdf"], {"password": "x"}, None),
    ("protect-pdf", ["scanned.pdf"], {"password": "x"}, None),
    ("unlock-pdf", ["restricted.pdf"], {}, None),
    ("change-permissions", ["large-600-pages.pdf"], {"ownerPassword": "x", "allowCopying": False}, None),
    ("jpg-to-pdf", ["landscape.jpg", "phone-photo.jpg"], {}, None),
    ("png-to-pdf", ["logo.png", "picture.webp", "banner.gif", "fax.tiff"], {}, None),
    # Step 3a: pages as pictures (the server engine writes them with MuPDF), pictures out of a file, text.
    ("pdf-to-jpg", ["report.pdf"], {"quality": "normal"}, None),
    ("pdf-to-jpg", ["report.pdf"], {"quality": "high"}, None),
    ("pdf-to-jpg", ["photos.pdf"], {"quality": "normal"}, None),
    ("pdf-to-jpg", ["scanned.pdf"], {"quality": "normal"}, None),
    ("pdf-to-jpg", ["large-600-pages.pdf"], {"quality": "screen"}, None),
    ("pdf-to-jpg", ["mixed-sizes.pdf"], {"quality": "normal", "grayscale": True}, None),
    ("pdf-to-png", ["report.pdf"], {"quality": "normal"}, None),
    ("pdf-to-png", ["photos.pdf"], {"quality": "normal"}, None),
    ("pdf-to-png", ["scripts.pdf"], {"quality": "normal"}, None),
    ("pdf-to-png", ["mixed-sizes.pdf"], {"quality": "screen", "transparent": True}, None),
    ("pdf-to-jpg", ["photos.pdf"], {"mode": "extract"}, None),
    ("pdf-to-png", ["pictures.pdf"], {"mode": "extract"}, None),
    ("pdf-to-txt", ["report.pdf"], {}, None),
    ("pdf-to-txt", ["large-600-pages.pdf"], {}, None),
    ("pdf-to-txt", ["columns.pdf"], {"order": "raw"}, None),
    ("crop-pdf", ["report.pdf"], {"mode": "auto"}, None),
    ("crop-pdf", ["photos.pdf"], {"mode": "auto"}, None),
    # Step 3b: what the editor, the form filler and Flatten PDF write.
    ("edit-pdf", ["report.pdf"], {"elements": PLACED}, None),
    ("add-text", ["large-600-pages.pdf"], {"elements": on_pages(600, lambda page: {"type": "text", "page": page, "x": 0.1, "y": 0.05, "text": f"Checked, page {page}", "fontSize": 12})}, None),
    ("add-text", ["report.pdf"], {"elements": [{"type": "text", "page": 1, "x": 0.1, "y": 0.5, "text": "Проверено - 確認済み - Ελέγχθηκε", "fontSize": 16}]}, None),
    ("add-images", ["mixed-sizes.pdf"], {"elements": FOUR_PICTURES}, {"photo": "phone-photo.jpg", "logo": "logo.png", "modern": "picture.webp", "moving": "banner.gif"}),
    ("add-images", ["report.pdf"], {"elements": [{"type": "image", "page": 2, "x": 0.2, "y": 0.4, "w": 0.6, "h": 0.3, "asset": "a"}]}, {"a": "landscape.jpg"}),
    ("add-shapes", ["large-600-pages.pdf"], {"elements": on_pages(600, lambda page: {"type": "rect", "page": page, "x": 0.1, "y": 0.1, "w": 0.3, "h": 0.1, "stroke": "#0044cc", "fill": "#ddeeff"})}, None),
    ("draw-on-pdf", ["scanned.pdf"], {"elements": on_pages(3, lambda page: {"type": "ink", "page": page, "strokes": [SCRIBBLE], "color": "#cc0000", "strokeWidth": 3})}, None),
    ("highlight-text", ["large-600-pages.pdf"], {"searches": ["stayed flat"]}, None),
    ("add-annotations", ["report.pdf"], {"elements": REMARKS, "author": "Reviewer One"}, None),
    ("fill-pdf-forms", ["form.pdf"], {"values": {"full_name": "Ada Lovelace", "notes": "First line\nSecond line", "subscribe": True}}, None),
    ("fill-pdf-forms", ["form-kinds.pdf"], {"values": EVERY_KIND}, None),
    ("flatten-pdf", ["annotated.pdf"], {}, None),
    ("flatten-pdf", ["form.pdf"], {}, None),
    ("flatten-pdf", ["report.pdf"], {"rasterize": True}, None),
    ("flatten-pdf", ["photos.pdf"], {"rasterize": True}, None),
    ("flatten-pdf", ["large-600-pages.pdf"], {"rasterize": True, "dpi": 96}, None),
    # Step 3c: text as pages, a PDF as a web page, files made smaller, comparisons, redactions.
    ("txt-to-pdf", ["notes.txt"], {}, None),
    ("txt-to-pdf", ["notes-windows.txt"], {"font": "serif"}, None),
    ("pdf-to-html", ["report.pdf"], {"mode": "layout"}, None),
    ("pdf-to-html", ["large-600-pages.pdf"], {"mode": "flow"}, None),
    ("pdf-to-html", ["photos.pdf"], {"mode": "layout"}, None),
    ("pdf-to-html", ["columns.pdf"], {"mode": "flow"}, None),
    ("compress-pdf", ["photos.pdf"], {"level": "low"}, None),
    ("compress-pdf", ["photos.pdf"], {"level": "recommended"}, None),
    ("compress-pdf", ["photos.pdf"], {"level": "extreme"}, None),
    ("compress-pdf", ["scanned.pdf"], {"level": "recommended"}, None),
    ("compress-pdf", ["pictures.pdf"], {"level": "recommended"}, None),
    ("compress-pdf", ["picture-encodings.pdf"], {"level": "extreme"}, None),
    ("compress-pdf", ["large-600-pages.pdf"], {"level": "recommended"}, None),
    ("compress-pdf", ["scripts.pdf"], {"level": "recommended"}, None),
    ("compress-pdf", ["annotated.pdf"], {"level": "recommended"}, None),
    ("optimize-pdf", ["photos.pdf"], {}, None),
    ("optimize-pdf", ["photos.pdf"], {"imageDpi": 96, "imageQuality": 50, "grayscale": True}, None),
    ("optimize-pdf", ["large-600-pages.pdf"], {"imageDpi": 0, "removeBookmarks": True}, None),
    ("compare-pdf", ["report.pdf", "report-v2.pdf"], {"mode": "text"}, None),
    ("compare-pdf", ["report.pdf", "report-v2.pdf"], {"mode": "overlay"}, None),
    ("compare-pdf", ["scanned.pdf", "scanned.pdf"], {"mode": "overlay"}, None),
    ("redact-pdf", ["customer-letter.pdf"], {"terms": ["Dana Whitfield"], "patterns": ["email", "phone", "card", "ssn"]}, None),
    ("redact-pdf", ["large-600-pages.pdf"], {"terms": ["committee"]}, None),
    ("redact-pdf", ["photos.pdf"], {"elements": on_pages(4, lambda page: {"type": "redact", "page": page, "x": 0.3, "y": 0.2, "w": 0.3, "h": 0.2})}, None),
    ("redact-pdf", ["scanned.pdf"], {"elements": on_pages(3, lambda page: {"type": "redact", "page": page, "x": 0.1, "y": 0.08, "w": 0.5, "h": 0.06})}, None),
    ("edit-pdf", ["report.pdf"], {"elements": [{"type": "erase", "page": 1, "x": 0.1, "y": 0.075, "w": 0.4, "h": 0.045}]}, None),
    ("edit-pdf", ["photos.pdf"], {"elements": on_pages(4, lambda page: {"type": "erase", "page": page, "x": 0.3, "y": 0.2, "w": 0.3, "h": 0.2})}, None),
]

rows = []
print(f"{'job':<96} {'input':>10} {'python':>10} {'rust':>10}  rust/python")
for tool, names, options, assets in JOBS:
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch)
        before = sum((SAMPLES / name).stat().st_size for name in names)
        first = python_engine(tool, names, options, folder, assets)
        second = rust_engine(tool, names, options, folder, assets)
        first = first if isinstance(first, str) else sum(first)
        second = second if isinstance(second, str) else sum(second)
        rows.append({"tool": tool, "files": names, "options": options, "inputBytes": before, "serverEngineBytes": first, "localEngineBytes": second})
        label = tool + " " + (" + ".join(names) if len(set(names)) > 1 or len(names) == 1 else f"{len(names)} x {names[0]}")
        if tool in ("compress-pdf", "optimize-pdf", "redact-pdf", "compare-pdf", "pdf-to-html", "txt-to-pdf") or (tool == "edit-pdf" and any(element.get("type") == "erase" for element in options.get("elements", []))):
            label += " " + json.dumps({key: value for key, value in options.items() if key != "elements"})[:40]
        shown = lambda size: f"{size:>10,}" if isinstance(size, int) else f"{size:>10}"
        ratio = f"{second / first:6.2f}" if isinstance(first, int) and isinstance(second, int) and first else "     -"
        print(f"{label[:96]:<96} {before:>10,} {shown(first)} {shown(second)}  {ratio}")

target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "docs" / "verification" / "phase-3c" / "result-sizes.json"
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(json.dumps({"note": "Size of the results: today's server engine (Python) and the native build of the local engine (Rust), same input files.", "rows": rows}, indent=2) + "\n", encoding="utf-8", newline="\n")
