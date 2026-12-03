"""A third opinion on redacted files: MuPDF and qpdf read what the local engine wrote.

    engine/.venv/Scripts/python scripts/experiments/redaction-third-opinion.py [--json file] folders or files...

The engine proves every page it redacts by reading its own result again
(local-engine/crates/render/src/redact.rs). This script is the proof of that proof, by programs
that had no part in it. Every PDF is redacted three times - a box in the middle of every page, a
band across the top of every page, and a word of the first page wherever it stands - and for
every result:

- qpdf opens the file, MuPDF opens it without repairing anything, and the pages are as many;
- MuPDF finds no character whose middle lies in a box, and does not find the word any more;
- every character that was clear of the boxes is still there, in its place;
- the boxes are filled with their colour;
- drawn small, the pages look as they did outside the boxes.

A page the engine could not prove is replaced by a picture of itself, and the result says so;
the checks hold for such a page as well. A file the engine refuses is counted as refused, with
the reason. A development tool: MuPDF and qpdf are not part of the product.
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
from pathlib import Path

import pikepdf
import pymupdf
from PIL import Image, ImageChops, ImageDraw

PROJECT = Path(__file__).resolve().parents[2]
ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))
pymupdf.TOOLS.mupdf_display_errors(False)

# The boxes of the first two rounds, as parts of the page: left, top, width, height.
MIDDLE = [0.3, 0.4, 0.4, 0.2]
TOP = [0.0, 0.05, 1.0, 0.25]
PAGES = 12


def engine(tool: str, path: Path, options: dict, password: str | None) -> tuple[dict, Path | None]:
    folder = Path(tempfile.mkdtemp(prefix="redaction-"))
    request = {"tool": tool, "options": options, "outputDir": str(folder), "seed": "third-opinion", "inputs": [{"path": str(path), "name": path.name, "password": password}]}
    done = subprocess.run([str(ENGINE)], input=json.dumps(request).encode("utf-8"), capture_output=True, timeout=900)
    lines = done.stdout.decode("utf-8", "replace").strip().splitlines()
    if not lines:
        return {"event": "error", "code": "CRASH", "message": done.stderr.decode("utf-8", "replace")[-200:]}, None
    answer = json.loads(lines[-1])
    if answer.get("event") != "result":
        return answer, None
    return answer, (folder / answer["outputs"][0]["file"] if answer.get("outputs") else None)


def shown(page: pymupdf.Page, rect) -> pymupdf.Rect:
    """MuPDF gives the places of text in the page before it is turned; the boxes are of the page as shown."""
    turned = pymupdf.Rect(rect) * page.rotation_matrix
    turned.normalize()
    return turned


def characters(page: pymupdf.Page):
    for block in page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES)["blocks"]:
        for line in block.get("lines", []):
            for span in line["spans"]:
                for char in span["chars"]:
                    if char["c"].strip():
                        yield char["c"], shown(page, char["bbox"])


def check(original: Path, result: Path, boxes: dict[int, list[list[float]]], password: str | None, fill=(0, 0, 0), slanted: frozenset[int] = frozenset()) -> list[str]:
    """`slanted` names the pages whose boxes are only the bounds of marks that run at a slant: what
    lies in such a box need not be under the mark, so the two checks that look inside a box are
    left out there (the search for the word, which the caller makes, is the check that counts)."""
    problems: list[str] = []
    try:
        with pikepdf.open(result, password=password or "") as strict_reader:
            faults = [str(fault) for fault in strict_reader.check_pdf_syntax()]
            if faults:
                problems.append(f"qpdf: {faults[0][:80]}")
    except Exception as error:  # noqa: BLE001
        return [f"qpdf does not open it: {str(error)[:80]}"]
    before, after = pymupdf.open(original), pymupdf.open(result)
    for document in (before, after):
        if document.needs_pass:
            document.authenticate(password or "")
    if after.is_repaired:
        problems.append("MuPDF had to repair it")
    if before.page_count != after.page_count:
        before.close()
        after.close()
        return problems + ["the number of pages changed"]
    for number, page_boxes in boxes.items():
        old, new = before[number - 1], after[number - 1]
        width, height = old.rect.width, old.rect.height
        if abs(new.rect.width - width) > 0.6 or abs(new.rect.height - height) > 0.6:
            problems.append(f"page {number}: its size changed")
            continue
        rects = [pymupdf.Rect(x * width, y * height, (x + w) * width, (y + h) * height) for x, y, w, h in page_boxes]

        # 1. No character with its middle in a box.
        inner = [rect + (0.5, 0.5, -0.5, -0.5) for rect in rects]
        left = [letter for letter, box in characters(new) if any(rect.contains(pymupdf.Point((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2)) for rect in inner)]
        if left and number not in slanted:
            problems.append(f"page {number}: {len(left)} characters left under a box: {''.join(left)[:30]!r}")

        # 2. Every character that was clear of the boxes is still there. (A remark or a field that
        # reaches into a box goes as a whole, by design: what it showed outside the box goes too.)
        grown = [rect + (-3, -3, 3, 3) for rect in rects]
        kept_remarks = {tuple(round(value) for value in shown(new, annotation.rect)) for annotation in (new.annots() or [])}
        gone = [shown(old, annotation.rect) for annotation in (old.annots() or []) if tuple(round(value) for value in shown(old, annotation.rect)) not in kept_remarks]
        gone += [shown(old, widget.rect) for widget in (old.widgets() or []) if any(shown(old, widget.rect).intersects(rect) for rect in rects)]
        around = [remark + (-6, -6, 6, 6) for remark in gone]

        def clear(page: pymupdf.Page) -> list[tuple[str, int, int]]:
            entries = [(letter, round(box.x0), round(box.y0)) for letter, box in characters(page) if not any(box.intersects(rect) or rect.contains(box.tl) for rect in grown)]
            return sorted(entry for entry in entries if not any(remark.contains(pymupdf.Point(entry[1], entry[2])) or remark.contains(pymupdf.Point(entry[1] + 1, entry[2] + 1)) for remark in around))

        was, now = clear(old), clear(new)
        if was != now:
            def near(entry, entries) -> bool:
                return any(other[0] == entry[0] and abs(other[1] - entry[1]) <= 1 and abs(other[2] - entry[2]) <= 1 for other in entries)

            missing = [entry for entry in was if not near(entry, now)]
            extra = [entry for entry in now if not near(entry, was)]
            if missing or extra:
                problems.append(f"page {number}: characters outside the boxes differ ({len(was)} -> {len(now)}; gone {missing[:4]}, new {extra[:4]})")

        # 3. The boxes are filled, and 4. the page looks as it did outside them.
        dpi = 50
        scale = dpi / 72
        first, second = old.get_pixmap(dpi=dpi, alpha=False), new.get_pixmap(dpi=dpi, alpha=False)
        picture_before = Image.frombytes("RGB", (first.width, first.height), first.samples)
        picture_after = Image.frombytes("RGB", (second.width, second.height), second.samples)
        if picture_before.size != picture_after.size:
            problems.append(f"page {number}: its picture changed size")
            continue
        for rect in rects:
            inside = (int(rect.x0 * scale) + 2, int(rect.y0 * scale) + 2, int(rect.x1 * scale) - 2, int(rect.y1 * scale) - 2)
            if number not in slanted and inside[2] > inside[0] and inside[3] > inside[1]:
                colours = picture_after.crop(inside).getcolors(1 << 20)
                wrong = sum(count for count, colour in colours if max(abs(colour[index] - fill[index] * 255) for index in range(3)) > 24)
                total = (inside[2] - inside[0]) * (inside[3] - inside[1])
                if wrong > total * 0.002:
                    problems.append(f"page {number}: a box is not filled ({wrong} of {total} pixels)")
        difference = ImageChops.difference(picture_before, picture_after).convert("L")
        mask = ImageDraw.Draw(difference)
        for rect in rects:
            mask.rectangle((rect.x0 * scale - 12, rect.y0 * scale - 12, rect.x1 * scale + 12, rect.y1 * scale + 12), fill=0)
        for rect in gone:
            mask.rectangle((rect.x0 * scale - 3, rect.y0 * scale - 3, rect.x1 * scale + 3, rect.y1 * scale + 3), fill=0)
        over = sum(difference.histogram()[49:])
        if over > max(20, picture_before.width * picture_before.height * 0.0015):
            problems.append(f"page {number}: looks different outside the boxes ({over} pixels)")
    before.close()
    after.close()
    return problems


def pages_with_slanted(path: Path, password: str | None, word: str) -> frozenset[int]:
    """The pages on which MuPDF finds the word in a line that runs neither across nor up or down."""
    document = pymupdf.open(path)
    if document.needs_pass:
        document.authenticate(password or "")
    found = set()
    for page in document:
        for quad in page.search_for(word, quads=True):
            if abs(quad.ul.y - quad.ur.y) > 0.5 and abs(quad.ul.x - quad.ur.x) > 0.5:
                found.add(page.number + 1)
    document.close()
    return frozenset(found)


def a_word_of(path: Path, password: str | None) -> str | None:
    """A word that stands several times on the first pages, as MuPDF reads them."""
    document = pymupdf.open(path)
    if document.needs_pass:
        document.authenticate(password or "")
    counted: Counter[str] = Counter()
    for page in list(document)[:3]:
        for word in page.get_text("text").split():
            plain = word.strip(".,;:!?()[]\"'")
            if len(plain) >= 5 and plain.isascii() and plain.isalpha():
                counted[plain] += 1
    return counted.most_common(1)[0][0] if counted else None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sources", nargs="+")
    parser.add_argument("--json")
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
    totals: dict[str, Counter] = {"a box in the middle": Counter(), "a band across the top": Counter(), "a word": Counter()}
    for path in files:
        password = passwords.get(path.name)
        try:
            document = pymupdf.open(path)
            if document.needs_pass and not document.authenticate(password or ""):
                continue
            count = min(document.page_count, PAGES)
        except Exception:  # noqa: BLE001 - a file MuPDF cannot open cannot be judged by it
            continue
        record: dict = {"file": path.name, "pages": document.page_count}
        records.append(record)
        rounds = [
            ("a box in the middle", {"elements": [{"type": "redact", "page": page, "x": MIDDLE[0], "y": MIDDLE[1], "w": MIDDLE[2], "h": MIDDLE[3]} for page in range(1, count + 1)]}, {page: [MIDDLE] for page in range(1, count + 1)}, None),
            ("a band across the top", {"elements": [{"type": "redact", "page": page, "x": TOP[0], "y": TOP[1], "w": TOP[2], "h": TOP[3]} for page in range(1, count + 1)]}, {page: [TOP] for page in range(1, count + 1)}, None),
        ]
        word = a_word_of(path, password)
        if word:
            found, _ = engine("find-text", path, {"terms": [word]}, password)
            matches = found.get("stats", {}).get("matches", []) if found.get("event") == "result" else []
            boxes: dict[int, list[list[float]]] = {}
            for match in matches:
                if match["page"] <= count:
                    boxes.setdefault(match["page"], []).append(match["rect"])
            if boxes:
                rounds.append(("a word", {"terms": [word]}, boxes, word))
        for name, options, boxes, term in rounds:
            answer, result = engine("redact-pdf", path, {**options, "removeMetadata": False}, password)
            if result is None:
                record[name] = {"refused": answer.get("code"), "why": str(answer.get("message", ""))[:160]}
                totals[name]["refused"] += 1
                continue
            slanted = pages_with_slanted(path, password, term) if term else frozenset()
            problems = check(path, result, boxes, password, slanted=slanted)
            if term:
                after = pymupdf.open(result)
                if after.needs_pass:
                    after.authenticate(password or "")
                still = sum(len(page.search_for(term)) for page in after)
                after.close()
                if still:
                    problems.append(f"the word is still found {still} times")
            stats = answer.get("stats", {})
            record[name] = {
                "redactions": stats.get("redactions"),
                "pagesAsPictures": stats.get("pagesAsPictures", 0),
                **({"why": stats.get("pagesAsPicturesWhy")} if stats.get("pagesAsPictures") else {}),
                **({"word": term} if term else {}),
                **({"pagesWhereTheWordRunsAtASlant": sorted(slanted)} if slanted else {}),
                "problems": problems,
            }
            totals[name]["clean" if not problems else "with a finding"] += 1
            totals[name]["pages as pictures"] += int(stats.get("pagesAsPictures", 0) > 0)
            shutil.rmtree(result.parent, ignore_errors=True)
        line = "  ".join(f"{name}: {('refused ' + str(value['refused'])) if 'refused' in value else ('clean' if not value['problems'] else '; '.join(value['problems'])[:140])}" for name, value in record.items() if isinstance(value, dict))
        print(f"{path.name}: {line}")

    summary = {name: dict(counts) for name, counts in totals.items()}
    print(json.dumps(summary))
    if arguments.json:
        target = Path(arguments.json)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({"engine": ENGINE.name, "reader": f"MuPDF {pymupdf.mupdf_version}, qpdf {pikepdf.__libqpdf_version__}", "pagesOfEachFile": PAGES, "totals": summary, "files": records}, indent=2) + "\n", encoding="utf-8", newline="\n")
    return 0 if all(counts.get("with a finding", 0) == 0 for counts in totals.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
