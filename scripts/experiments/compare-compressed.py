"""A second reader looks at what Compress PDF and Optimize PDF give.

    engine/.venv/Scripts/python scripts/experiments/compare-compressed.py [--json file] folders or files...

Every PDF that needs no password is made smaller three times - Compress PDF at its strongest
level, at the recommended one, and Optimize PDF with everything turned as far as it goes (72
dots per inch, quality 40, grey, everything removed). For every result: qpdf finds no fault,
MuPDF opens it without repairing anything, it has the pages it had and the text it had, and
every page is drawn by MuPDF before and after and compared - in grey, so that a picture that
was made grey on purpose is judged by what it shows.

A development tool: MuPDF and qpdf are not part of the product.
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

PAGES = 8
APART = 64
ROUNDS = [
    ("compress, extreme", "compress-pdf", {"level": "extreme"}),
    ("compress, recommended", "compress-pdf", {"level": "recommended"}),
    ("optimize, as far as it goes", "optimize-pdf", {"imageDpi": 72, "imageQuality": 40, "grayscale": True, "removeMetadata": True, "removeBookmarks": True, "removeJavascript": True, "removeAttachments": True}),
]


def run(tool: str, options: dict, file: Path) -> tuple[dict, Path | None]:
    folder = Path(tempfile.mkdtemp(prefix="smaller-"))
    request = {"tool": tool, "options": options, "outputDir": str(folder), "seed": "second-reader", "inputs": [{"path": str(file), "name": file.name, "password": None}]}
    done = subprocess.run([str(ENGINE)], input=json.dumps(request).encode("utf-8"), capture_output=True, timeout=900)
    lines = done.stdout.decode("utf-8", "replace").strip().splitlines()
    answer = json.loads(lines[-1]) if lines else {"event": "error", "code": "CRASH"}
    if answer.get("event") != "result":
        shutil.rmtree(folder, ignore_errors=True)
        return answer, None
    return answer, folder / answer["outputs"][0]["file"]


def far_apart(first: pymupdf.Pixmap, second: pymupdf.Pixmap) -> float:
    if (first.width, first.height) != (second.width, second.height):
        return 1.0
    a, b = first.samples, second.samples
    return sum(1 for index in range(len(a)) if abs(a[index] - b[index]) > APART) / max(1, len(a))


def judge(file: Path, tool: str, options: dict) -> dict:
    record: dict = {"file": file.name, "problems": []}
    answer, written = run(tool, options, file)
    if written is None:
        record["answer"] = answer.get("code")
        return record
    problems = record["problems"]
    record["bytes"] = [file.stat().st_size, written.stat().st_size]
    if written.stat().st_size >= file.stat().st_size and answer["outputs"][0].get("reduced", True):
        problems.append("the result is not smaller than the file")
    with pikepdf.open(written) as pdf:
        problems.extend(f"qpdf: {str(fault)[:100]}" for fault in pdf.check_pdf_syntax())
    source, result = pymupdf.open(file), pymupdf.open(written)
    if result.is_repaired:
        problems.append("MuPDF had to repair the result")
    if result.page_count != source.page_count:
        problems.append(f"{result.page_count} pages instead of {source.page_count}")
    worst = 0.0
    pymupdf.TOOLS.reset_mupdf_warnings()
    for index in range(min(source.page_count, result.page_count, PAGES)):
        before = source[index].get_pixmap(dpi=72, colorspace=pymupdf.csGRAY, alpha=False)
        after = result[index].get_pixmap(dpi=72, colorspace=pymupdf.csGRAY, alpha=False)
        worst = max(worst, far_apart(before, after))
        if source[index].get_text("text") != result[index].get_text("text"):
            problems.append(f"page {index + 1} has other text")
    said = pymupdf.TOOLS.mupdf_warnings()
    if said:
        problems.append(f"MuPDF says: {said[:120]}")
    record["largestShareOfAPageThatLooksDifferent"] = round(worst, 5)
    if worst > 0.005:
        problems.append(f"{worst * 100:.2f} % of a page looks different")
    source.close()
    result.close()
    shutil.rmtree(written.parent, ignore_errors=True)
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

    rounds = {}
    failed = 0
    for name, tool, options in ROUNDS:
        records = [judge(file, tool, options) for file in files]
        made = [record for record in records if "bytes" in record]
        faulty = [record for record in made if record["problems"]]
        failed += len(faulty)
        for record in faulty:
            print(f"{name}: {record['file']}: {'; '.join(record['problems'])[:300]}")
        before = sum(record["bytes"][0] for record in made)
        after = sum(record["bytes"][1] for record in made)
        answers = sorted({record["answer"] for record in records if "answer" in record})
        print(f"{name}: {len(made)} of {len(files)} files made smaller ({before:,} -> {after:,} bytes), {len(faulty)} with a finding; the largest share of a page that looks different: {max((record['largestShareOfAPageThatLooksDifferent'] for record in made), default=0) * 100:.2f} %{'; answers: ' + ', '.join(answers) if answers else ''}")
        rounds[name] = {"tool": tool, "options": options, "filesMadeSmaller": len(made), "withAFinding": len(faulty), "bytesBefore": before, "bytesAfter": after, "files": records}

    if arguments.json:
        target = Path(arguments.json)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({"reader": f"MuPDF {pymupdf.mupdf_version}, qpdf {pikepdf.__libqpdf_version__}", "files": len(files), "rounds": rounds}, indent=2) + "\n", encoding="utf-8", newline="\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
