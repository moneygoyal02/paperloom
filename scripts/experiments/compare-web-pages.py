"""A second reader looks at the web pages PDF to HTML writes.

    engine/.venv/Scripts/python scripts/experiments/compare-web-pages.py [--json file] folders or files...

For every PDF that needs no password, in both ways the tool offers ("layout" and "flow"):

- the page is read by Python's HTML parser: every tag that is opened is closed in its order,
  the page begins and ends as a web page does;
- nothing in it runs or leads anywhere: no script, no frame, no form, no link, no reaction to
  an event, and no address but pictures that stand in the page itself;
- it holds the letters PDF to TXT reads from the same file (the same reader gives both; what
  is compared is that the writer of the web page loses none and adds none), and the words
  MuPDF reads from the file are counted against it.

A development tool: MuPDF is not part of the product.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

import pymupdf

PROJECT = Path(__file__).resolve().parents[2]
ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))
pymupdf.TOOLS.mupdf_display_errors(False)

VOID = {"meta", "img", "br", "hr", "link", "input"}
FORBIDDEN = {"script", "iframe", "object", "embed", "form", "base", "link", "a"}


class Reader(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.open: list[str] = []
        self.text: list[str] = []
        self.problems: list[str] = []
        self.addresses: list[str] = []
        self.skipped = 0

    def handle_starttag(self, tag, attributes):
        if tag in FORBIDDEN:
            self.problems.append(f"<{tag}>")
        for name, value in attributes:
            if name in ("src", "href", "action", "srcset", "poster", "data"):
                self.addresses.append(value or "")
            if name.startswith("on"):
                self.problems.append(f"{name}=")
        if tag in ("style", "title"):
            self.skipped += 1
        if tag not in VOID:
            self.open.append(tag)

    def handle_endtag(self, tag):
        if tag in ("style", "title"):
            self.skipped -= 1
        if not self.open or self.open[-1] != tag:
            self.problems.append(f"</{tag}> closes {self.open[-1] if self.open else 'nothing'}")
        else:
            self.open.pop()

    def handle_data(self, data):
        if not self.skipped:
            self.text.append(data)


def run(tool: str, options: dict, file: Path) -> tuple[str | None, str | None]:
    folder = Path(tempfile.mkdtemp(prefix="web-page-"))
    request = {"tool": tool, "options": options, "outputDir": str(folder), "seed": "second-reader", "inputs": [{"path": str(file), "name": file.name, "password": None}]}
    done = subprocess.run([str(ENGINE)], input=json.dumps(request).encode("utf-8"), capture_output=True, timeout=900)
    lines = done.stdout.decode("utf-8", "replace").strip().splitlines()
    answer = json.loads(lines[-1]) if lines else {"event": "error", "code": "CRASH"}
    if answer.get("event") != "result":
        shutil.rmtree(folder, ignore_errors=True)
        return str(answer.get("code")), None
    text = (folder / answer["outputs"][0]["file"]).read_text(encoding="utf-8")
    shutil.rmtree(folder, ignore_errors=True)
    return None, text


def letters(text: str) -> Counter:
    return Counter(character for character in text if not character.isspace() and character != "\u00a0")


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

    records = []
    totals = {mode: Counter() for mode in ("layout", "flow")}
    failed = 0
    for file in files:
        record: dict = {"file": file.name}
        records.append(record)
        refused, plain = run("pdf-to-txt", {"pageBreaks": "none"}, file)
        if refused:
            record["text"] = refused
        ours = letters(plain or "")
        theirs = Counter(" ".join(page.get_text("text") for page in pymupdf.open(file)).split())
        for mode in ("layout", "flow"):
            answer, page = run("pdf-to-html", {"mode": mode}, file)
            if page is None:
                record[mode] = {"answer": answer}
                continue
            reader = Reader()
            reader.feed(page)
            reader.close()
            written = "".join(reader.text)
            found = letters(written)
            problems = list(reader.problems[:4])
            if reader.open:
                problems.append(f"left open: {reader.open[:4]}")
            away = [address[:40] for address in reader.addresses if not address.startswith("data:image/")]
            if away:
                problems.append(f"points to {away[:3]}")
            if not page.startswith("<!DOCTYPE html>") or not page.rstrip().endswith("</html>"):
                problems.append("does not begin and end as a web page does")
            missing = sum((ours - found).values())
            added = sum((found - ours).values())
            words = Counter(" ".join(reader.text).split())
            record[mode] = {
                "letters": sum(found.values()),
                "lettersOfTheTextThatAreMissing": missing,
                "lettersThatTheTextDoesNotHave": added,
                "words": sum(words.values()),
                "wordsMuPDFReadsThatAreNotThere": sum((theirs - words).values()),
                "pictures": len(reader.addresses) - len(away),
                "problems": problems,
            }
            totals[mode]["pages"] += 1
            totals[mode]["letters"] += sum(found.values())
            totals[mode]["missing"] += missing
            totals[mode]["added"] += added
            totals[mode]["words"] += sum(words.values())
            totals[mode]["notThere"] += sum((theirs - words).values())
            totals[mode]["pictures"] += len(reader.addresses) - len(away)
            if problems:
                failed += 1
                print(f"{file.name} ({mode}): {'; '.join(problems)[:300]}")
            if missing > 0:
                print(f"{file.name} ({mode}): {missing} letters of the text are not in the web page")
    for mode, counted in totals.items():
        print(f"{mode}: {counted['pages']} web pages, {counted['letters']:,} letters, {counted['missing']} missing, {counted['added']} added (signs of lists that a web page draws itself, signs shown in place of numbers of private use); {counted['pictures']} pictures in the pages; {counted['notThere']} of {counted['words']:,} words MuPDF reads are not there as such")
    if arguments.json:
        target = Path(arguments.json)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({"reader": f"Python's html.parser, MuPDF {pymupdf.mupdf_version}", "files": len(files), "totals": {mode: dict(counted) for mode, counted in totals.items()}, "pages": records}, indent=2) + "\n", encoding="utf-8", newline="\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
