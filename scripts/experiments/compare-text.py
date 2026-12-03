"""Compare the text the local engine reads from PDFs with the text MuPDF reads, page by page.

    engine/.venv/Scripts/python scripts/experiments/compare-text.py [--json file] [--show] files or folders...

For every page, in the order of the file ("raw") and in reading order, the words of both are
compared: the same words in the same order is what counts. How alike the lines are is reported
as well (1.0 means the same lines). A folder written by scripts/make-render-samples.py says
which of its files need a password. This is a development tool: MuPDF is not part of the product.
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import pymupdf

PROJECT = Path(__file__).resolve().parents[2]
ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))
FLAGS = pymupdf.TEXTFLAGS_TEXT & ~pymupdf.TEXT_PRESERVE_LIGATURES


def engine_pages(path: Path, order: str, password: str | None) -> tuple[list[str] | None, dict]:
    with tempfile.TemporaryDirectory() as folder:
        payload = {"tool": "pdf-to-txt", "options": {"order": order, "pageBreaks": "formfeed"}, "outputDir": folder, "inputs": [{"path": str(path), "name": "page.pdf", "password": password}]}
        completed = subprocess.run([str(ENGINE)], input=json.dumps(payload).encode("utf-8"), capture_output=True, timeout=600)
        lines = completed.stdout.decode("utf-8", "replace").strip().splitlines()
        if not lines:
            return None, {"code": "CRASH", "message": f"exit code {completed.returncode}: {completed.stderr.decode('utf-8', 'replace')[-300:]}"}
        answer = json.loads(lines[-1])
        if answer["event"] != "result":
            return None, answer
        text = (Path(folder) / answer["outputs"][0]["file"]).read_text(encoding="utf-8")
    pages = text.split("\f")
    # Every page ends with a line break and a form feed; nothing follows the last one.
    return [page.strip("\n") for page in pages[:-1]], answer


def reference_pages(path: Path, order: str, password: str | None) -> list[str]:
    document = pymupdf.open(path)
    if document.needs_pass:
        document.authenticate(password or "")
    pages = []
    for page in document:
        if page.rotation:
            page.remove_rotation()
        pages.append(page.get_text("text", sort=order == "reading", flags=FLAGS).strip("\n"))
    document.close()
    return pages


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", nargs="+")
    parser.add_argument("--json")
    parser.add_argument("--show", action="store_true", help="print the first difference of every page that differs")
    arguments = parser.parse_args()

    passwords: dict[str, str] = {}
    files: list[Path] = []
    for source in arguments.sources:
        path = Path(source)
        files.extend(sorted(path.rglob("*.pdf")) if path.is_dir() else [path])
        listed = path / "samples.json" if path.is_dir() else None
        if listed and listed.is_file():
            for entry in json.loads(listed.read_text(encoding="utf-8"))["written"]:
                if entry.get("password"):
                    passwords[entry["file"]] = entry["password"]

    records = []
    totals = {"pages": 0, "raw": 0, "reading": 0, "sameWordsAnyOrder": 0, "words": 0}
    compared: dict[str, str] = {}
    for path in files:
        password = passwords.get(path.name)
        record: dict = {"file": path.name}
        records.append(record)
        # A file that is in two folders under two names is compared once.
        checksum = hashlib.sha256(path.read_bytes()).hexdigest()
        if checksum in compared:
            record["sameFileAs"] = compared[checksum]
            print(f"{path.name}: the same file as {compared[checksum]}, not compared again")
            continue
        compared[checksum] = path.name
        try:
            theirs = {order: reference_pages(path, order, password) for order in ("raw", "reading")}
        except Exception as error:
            # The message names the file with its whole path; a record says the name only.
            said = re.sub(r"'[^']*" + re.escape(path.name) + "'", f"'{path.name}'", str(error))
            record["reference"] = f"MuPDF cannot read it: {said[:80]}"
            continue
        if not any(text.strip() for text in theirs["raw"]):
            ours, answer = engine_pages(path, "raw", password)
            record["noText"] = answer.get("code") == "NO_TEXT"
            print(f"{path.name}: no text for MuPDF; the engine says {answer.get('code') or 'it has text'}")
            continue
        record["pages"] = []
        line = [path.name + ":"]
        for order in ("raw", "reading"):
            ours, answer = engine_pages(path, order, password)
            if ours is None:
                record[order] = f"{answer.get('code')}: {answer.get('message', '')[:120]}"
                line.append(f"{order}: {record[order]}")
                continue
            if len(ours) != len(theirs[order]):
                record[order] = f"{len(ours)} pages of text for {len(theirs[order])} pages"
                line.append(f"{order}: {record[order]}")
                continue
            same = 0
            for index, (mine, reference) in enumerate(zip(ours, theirs[order])):
                my_words, their_words = mine.split(), reference.split()
                entry = {"page": index + 1, "order": order, "words": len(their_words), "sameWords": my_words == their_words, "sameWordsAnyOrder": sorted(my_words) == sorted(their_words)}
                entry["lines"] = round(difflib.SequenceMatcher(None, mine.splitlines(), reference.splitlines(), autojunk=False).ratio(), 3)
                if not entry["sameWords"]:
                    matcher = difflib.SequenceMatcher(None, my_words, their_words, autojunk=False)
                    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
                        if tag != "equal":
                            entry["first"] = {"ours": " ".join(my_words[max(0, i1 - 2):i2 + 2])[:160], "theirs": " ".join(their_words[max(0, j1 - 2):j2 + 2])[:160]}
                            break
                    if arguments.show:
                        print(f"   {path.name} page {index + 1} ({order}): ours “{entry['first']['ours']}” / MuPDF “{entry['first']['theirs']}”")
                same += entry["sameWords"]
                record["pages"].append(entry)
                if order == "raw":
                    totals["pages"] += 1
                    totals["words"] += len(their_words)
                    totals["sameWordsAnyOrder"] += entry["sameWordsAnyOrder"]
                totals[order] += entry["sameWords"]
            worst = min((entry["lines"] for entry in record["pages"] if entry["order"] == order), default=1.0)
            line.append(f"{order}: {same} of {len(ours)} pages with the same words in the same order, lines at least {worst:.3f} alike;")
        print(" ".join(line))

    print(json.dumps(totals))
    if arguments.json:
        # With the line endings of the repository, whatever the system: the record is a committed file.
        Path(arguments.json).write_text(json.dumps({"totals": totals, "files": records}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    return 0 if totals["raw"] == totals["pages"] and totals["reading"] == totals["pages"] else 1


if __name__ == "__main__":
    sys.exit(main())
