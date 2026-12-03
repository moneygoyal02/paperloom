"""Time of the server engine (Python, MuPDF) for the large jobs of step 3c.

Run from the engine folder with its virtual environment:

    cd engine
    .venv/Scripts/python.exe ../scripts/experiments/time-server-engine.py      (Windows)
    .venv/bin/python ../scripts/experiments/time-server-engine.py              (elsewhere)

The jobs are those of `node scripts/measure-engine-memory.mjs --step 3c` that work on a large
file, under the same names, on the files that script uses (tests/.tmp/large-render, made by
scripts/make-large-render-samples.py; run the memory script first, it makes what is missing).
What the local engine takes for them - its WebAssembly build, in Node - is part of that script's
record; this one adds what the engine of the server takes, called as its tests call it: one run
each, on one processor core, no queue and no HTTP around it. Prints a table and writes
docs/verification/phase-3c/server-engine-times.json (another file can be named as the first
argument). A job that the server engine answers with an error has the code of that answer.
"""

import contextlib
import io
import json
import sys
import tempfile
import time
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2] / "engine"
sys.path.insert(0, str(ENGINE))
sys.path.insert(0, str(ENGINE / "tests"))

import conftest  # noqa: E402  (the test suite's runner: it calls the tool handlers as the server does)

ROOT = ENGINE.parent
SAMPLES = ROOT / "tests" / "engine" / "reference" / "files"
LARGE = ROOT / "tests" / ".tmp" / "large-render"


def on_pages(pages: int, kind: str, box: tuple[float, float, float, float]) -> list[dict]:
    x, y, w, h = box
    return [{"type": kind, "page": page, "x": x, "y": y, "w": w, "h": h} for page in range(1, pages + 1)]


def text_file(megabytes: int, folder: Path) -> Path:
    """The plain text of tests/engine/measure-job.ts (`text:4`), line for line."""
    words = ["quarterly", "figures", "follow", "the", "plan", "closely", "and", "every", "department", "reports", "its", "own", "numbers", "in", "table", "below"]
    lines = []
    length = 0
    line = 0
    while length < megabytes * 1024 * 1024:
        text = "" if line % 40 == 39 else " ".join(words[(line * 7 + word * 3) % len(words)] for word in range(12))
        lines.append(text)
        length += len(text) + 1
        line += 1
    path = folder / f"text-{megabytes}.txt"
    path.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    return path


MIDDLE = (0.2, 0.3, 0.5, 0.2)

# (the name of the job in scripts/measure-engine-memory.mjs, tool, files, options)
JOBS = [
    ("text to PDF: 4 MB", "txt-to-pdf", ["text:4"], {}),
    ("large: web page of album 64 MB", "pdf-to-html", ["album-64.pdf"], {"mode": "flow"}),
    ("large: web page of scan 64 MB", "pdf-to-html", ["scan-64.pdf"], {"mode": "layout"}),
    ("large: web page of 5000 pages", "pdf-to-html", ["text-5000.pdf"], {"mode": "flow"}),
    ("large: web page of a fax", "pdf-to-html", ["fax-400.pdf"], {"mode": "layout"}),
    ("large: compress album 64 MB", "compress-pdf", ["album-64.pdf"], {"level": "recommended"}),
    ("large: compress album, low", "compress-pdf", ["album-64.pdf"], {"level": "low"}),
    ("large: compress scan, extreme", "compress-pdf", ["scan-64.pdf"], {"level": "extreme"}),
    ("large: compress 5000 pages", "compress-pdf", ["text-5000.pdf"], {"level": "recommended"}),
    ("large: compress album 128 MB", "compress-pdf", ["album-128.pdf"], {"level": "recommended"}),
    ("large: optimize album 64 MB", "optimize-pdf", ["album-64.pdf"], {}),
    ("large: optimize, fast web view", "optimize-pdf", ["album-64.pdf"], {"imageDpi": 0, "linearize": True}),
    ("large: compare 2 x 64 MB, text", "compare-pdf", ["album-64.pdf", "reviewed-64.pdf"], {"mode": "text"}),
    ("large: compare 2 x 64 MB, look", "compare-pdf", ["album-64.pdf", "reviewed-64.pdf"], {"mode": "overlay"}),
    ("large: redact boxes, album 64 MB", "redact-pdf", ["album-64.pdf"], {"elements": on_pages(26, "redact", MIDDLE)}),
    ("large: redact one box, album", "redact-pdf", ["album-64.pdf"], {"elements": [{"type": "redact", "page": 3, "x": 0.2, "y": 0.3, "w": 0.5, "h": 0.2}]}),
    ("large: redact a word, album", "redact-pdf", ["album-64.pdf"], {"terms": ["Photograph"]}),
    ("large: redact boxes, scan 64 MB", "redact-pdf", ["scan-64.pdf"], {"elements": on_pages(38, "redact", MIDDLE)}),
    ("large: redact a word, 5000 pages", "redact-pdf", ["text-5000.pdf"], {"terms": ["quarterly"]}),
    ("large: redact boxes on a fax", "redact-pdf", ["fax-400.pdf"], {"elements": on_pages(400, "redact", MIDDLE)}),
    ("redact: a word in 600 pages", "redact-pdf", ["sample:large-600-pages.pdf"], {"terms": ["document"]}),
    ("large: erase boxes, album 64 MB", "edit-pdf", ["album-64.pdf"], {"elements": on_pages(26, "erase", MIDDLE)}),
    ("recognise: scans, 3 pages", "pdf-to-txt", ["sample:scanned.pdf"], {"ocr": True}),
]

only = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else ""
rows = []
print(f"{'job':<36} {'input':>9} {'result':>9} {'seconds':>8}")
with tempfile.TemporaryDirectory() as scratch:
    folder = Path(scratch)
    for label, tool, names, options in JOBS:
        if only and only not in label:
            continue
        files = []
        for name in names:
            if name.startswith("text:"):
                files.append(text_file(int(name[5:]), folder))
            elif name.startswith("sample:"):
                files.append(SAMPLES / name[7:])
            else:
                files.append(LARGE / name)
        missing = [str(file) for file in files if not file.exists()]
        if missing:
            raise SystemExit(f"missing: {', '.join(missing)} - run node scripts/measure-engine-memory.mjs --step 3c first")
        runner = conftest.Runner(folder / label.replace(":", "").replace(" ", "-"))
        before = sum(file.stat().st_size for file in files)
        started = time.perf_counter()
        try:
            # What the engine says about its progress goes to standard output, and is not wanted here.
            with contextlib.redirect_stdout(io.StringIO()):
                result = runner.run(tool, files, options)
            seconds = time.perf_counter() - started
            after = sum(path.stat().st_size for path in result.paths)
            answer = None
        except Exception as error:  # noqa: BLE001 - an answer of the engine is part of the table
            seconds = time.perf_counter() - started
            after = None
            answer = str(getattr(error, "code", type(error).__name__))
        rows.append({"label": label, "tool": tool, "files": names, "inputBytes": before, "outputBytes": after, "seconds": round(seconds, 2), "answer": answer})
        shown = f"{after / 1_000_000:8.1f}M" if after is not None else f"{answer:>9}"
        print(f"{label:<36} {before / 1_000_000:8.1f}M {shown} {seconds:8.1f}", flush=True)

named = [argument for argument in sys.argv[1:] if not argument.startswith("--") and argument != only]
target = Path(named[0]) if named else ROOT / "docs" / "verification" / "phase-3c" / "server-engine-times.json"
target.parent.mkdir(parents=True, exist_ok=True)
note = "Time of the server engine (Python, MuPDF, one core) for the large jobs of step 3c; the local engine's times for the same jobs are in engine-memory-node.json."
target.write_text(json.dumps({"note": note, "rows": rows}, indent=2) + "\n", encoding="utf-8", newline="\n")
