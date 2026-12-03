"""Compare what the local engine draws with what MuPDF draws, page by page.

    engine/.venv/Scripts/python scripts/experiments/compare-rendering.py [--dpi 96] [--out folder] [--json file] files or folders...

For every page of every PDF the native build of the Rust engine (PDF to PNG) and MuPDF draw the
page at the same resolution. Two numbers say how far apart the pictures are:

    mean     the mean difference of the grey levels (0 to 255), pixel by pixel
    coarse   the share of the page, in percent, where the pictures still differ by more than 32
             levels after both have been reduced to a quarter of their width and height - what
             remains when the edges of letters and lines, which no two renderers draw alike, are
             averaged out: a missing word, a picture in the wrong place, another colour

A page is beyond the thresholds (--mean, --coarse) when either number is. With --out the pages
beyond them are saved side by side. This is a development tool: MuPDF is not part of the product.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pymupdf
from PIL import Image, ImageChops, ImageStat

PROJECT = Path(__file__).resolve().parents[2]
ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))


def engine_pages(path: Path, dpi: int, folder: Path, password: str | None) -> tuple[list[Path], dict]:
    payload = {
        "tool": "pdf-to-png",
        "options": {"dpi": dpi},
        "outputDir": str(folder),
        "inputs": [{"path": str(path), "name": "page.pdf", "password": password}],
    }
    started = time.perf_counter()
    completed = subprocess.run([str(ENGINE)], input=json.dumps(payload).encode("utf-8"), capture_output=True, timeout=600)
    elapsed = time.perf_counter() - started
    lines = completed.stdout.decode("utf-8", "replace").strip().splitlines()
    if not lines:
        return [], {"event": "error", "code": "CRASH", "message": f"exit code {completed.returncode}: {completed.stderr.decode('utf-8', 'replace')[-300:]}"}
    answer = json.loads(lines[-1])
    answer["seconds"] = elapsed
    if answer["event"] != "result":
        return [], answer
    return [folder / entry["file"] for entry in answer["outputs"]], answer


def compare(ours: Image.Image, theirs: Image.Image) -> dict:
    result = {"size": list(ours.size), "theirSize": list(theirs.size)}
    if ours.size != theirs.size:
        # One pixel of rounding is not a difference in what was drawn.
        if abs(ours.width - theirs.width) > 1 or abs(ours.height - theirs.height) > 1:
            result.update(mean=255.0, coarse=100.0, sizeMismatch=True)
            return result
        width, height = min(ours.width, theirs.width), min(ours.height, theirs.height)
        ours, theirs = ours.crop((0, 0, width, height)), theirs.crop((0, 0, width, height))
    difference = ImageChops.difference(ours.convert("L"), theirs.convert("L"))
    result["mean"] = round(ImageStat.Stat(difference).mean[0], 3)
    small = (max(1, ours.width // 4), max(1, ours.height // 4))
    coarse = ImageChops.difference(ours.convert("L").resize(small, Image.BOX), theirs.convert("L").resize(small, Image.BOX))
    beyond = sum(coarse.histogram()[33:])
    result["coarse"] = round(100.0 * beyond / (small[0] * small[1]), 3)
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", nargs="+")
    parser.add_argument("--dpi", type=int, default=96)
    # Two renderers do not draw the edge of a letter alike: a page full of small text comes to a
    # mean difference of 2 to 3 levels without anything being wrong (docs/13-phase-3a-verification.md).
    parser.add_argument("--mean", type=float, default=4.0)
    parser.add_argument("--coarse", type=float, default=0.5)
    parser.add_argument("--out")
    parser.add_argument("--json")
    parser.add_argument("--passwords", default="{}", help='JSON, file name to password')
    parser.add_argument("--max-pages", type=int, default=12, help="pages compared per file (spread over the file)")
    arguments = parser.parse_args()
    passwords = json.loads(arguments.passwords)

    files: list[Path] = []
    for source in arguments.sources:
        path = Path(source)
        files.extend(sorted(path.rglob("*.pdf")) if path.is_dir() else [path])
        # The folder of scripts/make-render-samples.py says which of its files need a password.
        listed = path / "samples.json" if path.is_dir() else None
        if listed and listed.is_file():
            for entry in json.loads(listed.read_text(encoding="utf-8"))["written"]:
                if entry.get("password"):
                    passwords.setdefault(entry["file"], entry["password"])

    records = []
    beyond = 0
    failed = 0
    for path in files:
        password = passwords.get(path.name)
        record = {"file": path.name, "bytes": path.stat().st_size, "pages": []}
        records.append(record)
        try:
            document = pymupdf.open(path)
            if document.needs_pass and not document.authenticate(password or ""):
                raise ValueError("password")
        except Exception as error:
            record["reference"] = f"MuPDF cannot open it: {str(error)[:80]}"
            print(f"{path.name}: {record['reference']}")
            continue
        with tempfile.TemporaryDirectory() as folder:
            pictures, answer = engine_pages(path, arguments.dpi, Path(folder), password)
            if answer["event"] != "result":
                record["engine"] = f"{answer.get('code')}: {answer.get('message', '')[:120]}"
                failed += 1
                print(f"{path.name}: the engine gave no pictures - {record['engine']}")
                continue
            record["seconds"] = round(answer["seconds"], 3)
            record["peakMemory"] = answer.get("peakMemory")
            if len(pictures) != document.page_count:
                record["engine"] = f"{len(pictures)} pictures for {document.page_count} pages"
                failed += 1
                print(f"{path.name}: {record['engine']}")
                continue
            count = document.page_count
            chosen = range(count) if count <= arguments.max_pages else sorted({round(step * (count - 1) / (arguments.max_pages - 1)) for step in range(arguments.max_pages)})
            worst = {"mean": 0.0, "coarse": 0.0}
            for index in chosen:
                page = document[index]
                zoom = arguments.dpi / 72.0
                longest = max(page.rect.width, page.rect.height) * zoom
                if longest > 12000:
                    zoom *= 12000 / longest
                pixmap = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csRGB, alpha=False)
                theirs = Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)
                with Image.open(pictures[index]) as opened:
                    ours = opened.convert("RGB")
                measured = compare(ours, theirs)
                measured["page"] = index + 1
                record["pages"].append(measured)
                worst = {key: max(worst[key], measured[key]) for key in worst}
                if measured["mean"] > arguments.mean or measured["coarse"] > arguments.coarse:
                    beyond += 1
                    measured["beyond"] = True
                    if arguments.out:
                        target = Path(arguments.out)
                        target.mkdir(parents=True, exist_ok=True)
                        side = Image.new("RGB", (ours.width + theirs.width + 12, max(ours.height, theirs.height)), (200, 30, 30))
                        side.paste(ours, (0, 0))
                        side.paste(theirs, (ours.width + 12, 0))
                        side.save(target / f"{path.stem}-page-{index + 1}.png")
            record["worst"] = worst
            flag = "  <-- beyond the thresholds" if any(page.get("beyond") for page in record["pages"]) else ""
            print(f"{path.name}: {len(record['pages'])} of {count} pages compared, worst mean {worst['mean']:.3f}, worst coarse {worst['coarse']:.3f} %, {record['seconds']} s{flag}")
        document.close()

    compared = sum(len(record["pages"]) for record in records)
    summary = {"dpi": arguments.dpi, "thresholds": {"mean": arguments.mean, "coarse": arguments.coarse}, "files": len(files), "pagesCompared": compared, "pagesBeyond": beyond, "filesWithoutPictures": failed}
    print(json.dumps(summary))
    if arguments.json:
        # With the line endings of the repository, whatever the system: the record is a committed file.
        Path(arguments.json).write_text(json.dumps({"summary": summary, "files": records}, indent=1) + "\n", encoding="utf-8", newline="\n")
    return 1 if beyond or failed else 0


if __name__ == "__main__":
    sys.exit(main())
