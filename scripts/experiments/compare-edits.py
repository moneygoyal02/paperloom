"""Compare what the local engine makes of the jobs of the editor, the form filler and Flatten PDF
with what the server engine (MuPDF) makes of the same jobs.

    engine/.venv/Scripts/python scripts/experiments/compare-edits.py [--json file] [--pictures folder] [--only id ...]

The jobs are the cases of the engine check for these tools (scripts/engine-check-cases.mjs) that
give files, on the sample files of tests/engine/reference/files. Both engines run every job. The
results are then looked at with MuPDF, page by page:

- drawn at 72 dots per inch and compared pixel by pixel: the mean difference of a colour (of
  255), and the share of the pixels that differ clearly (by more than 64 of 255);
- the words on the page, in any order;
- the annotations that are left, by kind, and the fields of the form with what they hold.

The two engines are not meant to give the same file. They put the same things in the same
places; how a note, a highlight or the text of a field is drawn is each engine's own. The
numbers say how far apart the pages are; `--pictures` writes both pages next to each other for
every page that differs clearly, to be looked at.

A development tool: MuPDF is not part of the product.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

import pymupdf
from PIL import Image, ImageChops, ImageStat

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT / "engine"))

from pdfengine.__main__ import _tool_table  # noqa: E402
from pdfengine.core import EngineError, InputFile, Job  # noqa: E402

ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))
FILES = PROJECT / "tests" / "engine" / "reference" / "files"
TOOLS = {"edit-pdf", "add-text", "add-images", "add-shapes", "add-signatures", "highlight-text", "draw-on-pdf", "add-annotations", "fill-pdf-forms", "flatten-pdf"}
# A pixel that differs by more than this, of 255, differs clearly: not an edge drawn a shade lighter.
CLEARLY = 64
FLAGS = pymupdf.TEXTFLAGS_TEXT & ~pymupdf.TEXT_PRESERVE_LIGATURES


def cases() -> list[dict]:
    listed = subprocess.run(
        ["node", "-e", "import('./scripts/engine-check-cases.mjs').then((cases) => console.log(JSON.stringify(cases.CASES)))"],
        cwd=PROJECT, capture_output=True, text=True, encoding="utf-8", check=True,
    )
    return [entry for entry in json.loads(listed.stdout) if entry["tool"] in TOOLS and not entry.get("fails")]


def run_local(entry: dict, folder: Path) -> dict:
    payload = {
        "tool": entry["tool"],
        "options": entry["options"],
        "outputDir": str(folder),
        "seed": "compare",
        "inputs": [{"path": str(FILES / item["name"]), "name": item["name"], "password": item.get("password")} for item in entry["files"]]
        + [{"path": str(FILES / item["name"]), "name": item["name"], "role": "asset", "key": item["key"]} for item in entry.get("assets", [])],
    }
    completed = subprocess.run([str(ENGINE)], input=json.dumps(payload).encode("utf-8"), capture_output=True, timeout=600)
    lines = completed.stdout.decode("utf-8", "replace").strip().splitlines()
    if not lines:
        return {"event": "error", "code": "CRASH", "message": completed.stderr.decode("utf-8", "replace")[-300:]}
    return json.loads(lines[-1])


def run_server(entry: dict, folder: Path) -> dict:
    inputs = [InputFile(path=FILES / item["name"], name=item["name"], password=item.get("password"), index=index) for index, item in enumerate(entry["files"])]
    inputs += [InputFile(path=FILES / item["name"], name=item["name"], role="asset", key=item["key"], index=-1) for item in entry.get("assets", [])]
    output = folder / "out"
    output.mkdir()
    job = Job(tool=entry["tool"], inputs=inputs, options=dict(entry["options"]), output_dir=output, work_dir=folder / "work", env={})
    try:
        _tool_table()[entry["tool"]](job)
    except EngineError as error:
        return {"event": "error", "code": error.code, "message": error.message}
    return {"event": "result", "outputs": job.outputs, "stats": job.stats, "notes": job.notes}


def opened(path: Path, password: str | None) -> pymupdf.Document:
    document = pymupdf.open(path)
    if document.needs_pass:
        document.authenticate(password or "")
    return document


def described(page: pymupdf.Page) -> dict:
    return {
        "size": [round(page.rect.width, 1), round(page.rect.height, 1)],
        "words": sorted(word[4] for word in page.get_text("words", flags=FLAGS)),
        "annotations": dict(sorted(Counter(annotation.type[1] for annotation in page.annots()).items())),
        "fields": {f"{widget.field_name}:{widget.on_state() or ''}" if widget.field_type in (2, 5) else widget.field_name: widget.field_value for widget in page.widgets()},
        "pictures": len(page.get_images()),
    }


def drawn(page: pymupdf.Page) -> Image.Image:
    pixmap = page.get_pixmap(dpi=72, alpha=False)
    return Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json")
    parser.add_argument("--pictures")
    parser.add_argument("--only", nargs="*")
    arguments = parser.parse_args()
    pictures = Path(arguments.pictures) if arguments.pictures else None
    if pictures:
        pictures.mkdir(parents=True, exist_ok=True)

    records = []
    for entry in cases():
        if arguments.only and entry["id"] not in arguments.only:
            continue
        record: dict = {"id": entry["id"], "tool": entry["tool"]}
        records.append(record)
        password = next((item.get("password") for item in entry["files"] if item.get("password")), None)
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            local, server = run_local(entry, Path(first)), run_server(entry, Path(second))
            if local["event"] != "result" or server["event"] != "result":
                record["outcome"] = {"local": local.get("code", "result"), "server": server.get("code", "result")}
                continue
            record["stats"] = {"local": local["stats"], "server": server["stats"]}
            local_files = {output["name"]: Path(first) / output["file"] for output in local["outputs"]}
            server_files = {output["name"]: Path(second) / "out" / output["file"] for output in server["outputs"]}
            record["files"] = {"local": sorted(local_files), "server": sorted(server_files)}
            pages = []
            for name in sorted(set(local_files) & set(server_files)):
                ours, theirs = opened(local_files[name], password), opened(server_files[name], password)
                if ours.page_count != theirs.page_count:
                    pages.append({"file": name, "pages": [ours.page_count, theirs.page_count]})
                    continue
                for number in range(ours.page_count):
                    one, other = ours[number], theirs[number]
                    said = {"file": name, "page": number + 1}
                    left, right = described(one), described(other)
                    for key in left:
                        if left[key] != right[key]:
                            said[key] = {"local": left[key], "server": right[key]} if key != "words" else {"onlyLocal": sorted((Counter(left[key]) - Counter(right[key])).elements())[:12], "onlyServer": sorted((Counter(right[key]) - Counter(left[key])).elements())[:12]}
                    first_picture, second_picture = drawn(one), drawn(other)
                    if first_picture.size == second_picture.size:
                        difference = ImageChops.difference(first_picture, second_picture)
                        clearly = difference.convert("L").point(lambda level: 255 if level > CLEARLY else 0)
                        said["mean"] = round(sum(ImageStat.Stat(difference).mean) / 3, 3)
                        said["clearly"] = round(sum(clearly.histogram()[1:]) / (first_picture.width * first_picture.height), 5)
                        if pictures and said["clearly"] > 0.0005:
                            sheet = Image.new("RGB", (first_picture.width * 2 + 12, first_picture.height), (190, 190, 190))
                            sheet.paste(first_picture, (0, 0))
                            sheet.paste(second_picture, (first_picture.width + 12, 0))
                            sheet.save(pictures / f"{entry['id']}-{name}-{number + 1}.png")
                    pages.append(said)
                ours.close()
                theirs.close()
            record["pages"] = pages

    compared = [page for record in records for page in record.get("pages", []) if "mean" in page]
    print(f"{len(records)} jobs, {len(compared)} pages drawn by both engines")
    for record in records:
        if "outcome" in record:
            print(f"  {record['id']}: local {record['outcome']['local']}, server {record['outcome']['server']}")
            continue
        worst = max((page.get("clearly", 0) for page in record["pages"]), default=0)
        mean = max((page.get("mean", 0) for page in record["pages"]), default=0)
        other = sorted({key for page in record["pages"] for key in page if key not in {"file", "page", "mean", "clearly"}})
        files = "" if record["files"]["local"] == record["files"]["server"] else f" files {record['files']}"
        print(f"  {record['id']}: at most {worst:.3%} of a page differs clearly, mean at most {mean:.2f} of 255{'; differs in ' + ', '.join(other) if other else ''}{files}")
    if arguments.json:
        Path(arguments.json).write_text(json.dumps({"jobs": records}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
