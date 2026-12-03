"""How well the text of scanned pages is recognised (docs/15-phase-3c-verification.md, section 5.4).

    engine/.venv/Scripts/python scripts/experiments/compare-recognition.py [--json file] [engine]

Pages of text are turned into scans - drawn by MuPDF at a resolution, stored as grey JPEG
pictures, one a page, without any text - and given to PDF to TXT with text recognition. What
comes back is compared with the words the pages were made from, as MuPDF reads them.

The pages: four samples of the engine check (tests/engine/reference/files) - a report, prose, two
columns with a table, a record with a name and numbers - and two that are made here: one in
print from 12 down to 5 points, and one with sentences in German, French, Spanish, Polish and
Czech, set in a font that has their letters (public/engine/NotoSans-Regular).

The engine is the native program (cargo build --release in local-engine); the reader is the one
a browser fetches (Tesseract compiled to WebAssembly, with what it has learned about English),
run through scripts/engine-helper.mjs. Prints a table and writes
docs/verification/phase-3c/recognised-text.json.
"""

from __future__ import annotations

import io
import json
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

import pymupdf
from PIL import Image, ImageChops, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
PAGES = 4
# Clean scans at four resolutions, and one as a sheet-fed scanner or a phone gives it: 200 dots
# per inch, the sheet turned by a little more than a degree, slightly out of focus, grainy, and
# packed hard.
RESOLUTIONS = ("300", "200", "150", "100", "200, rough")


def scan_of(source: pymupdf.Document, kind: str, target: Path) -> None:
    """The first pages of a document as a scanner would store them."""
    rough = kind.endswith("rough")
    resolution = int(kind.split(",")[0])
    scan = pymupdf.open()
    for page in list(source)[:PAGES]:
        drawn = page.get_pixmap(dpi=resolution, colorspace=pymupdf.csGRAY, alpha=False)
        sheet_picture = Image.frombytes("L", (drawn.width, drawn.height), drawn.samples)
        if rough:
            sheet_picture = sheet_picture.rotate(1.3, resample=Image.Resampling.BICUBIC, fillcolor=255).filter(ImageFilter.GaussianBlur(0.6))
            grain = Image.effect_noise(sheet_picture.size, 22)
            sheet_picture = ImageChops.add(sheet_picture, grain, scale=1.0, offset=-128)
        picture = io.BytesIO()
        sheet_picture.save(picture, format="JPEG", quality=45 if rough else 80)
        sheet = scan.new_page(width=page.rect.width, height=page.rect.height)
        sheet.insert_image(sheet.rect, stream=picture.getvalue())
    scan.save(target, deflate=True)
    scan.close()


def recognised(engine: str, scan: Path) -> tuple[list[str] | None, str]:
    folder = Path(tempfile.mkdtemp(prefix="recognition-"))
    node = shutil.which("node")
    request = {
        "tool": "pdf-to-txt",
        "options": {"ocr": True, "pageBreaks": "formfeed"},
        "outputDir": str(folder),
        "seed": "recognition",
        "inputs": [{"path": str(scan), "name": scan.name, "password": None}],
        "recogniser": [node, str(ROOT / "scripts" / "engine-helper.mjs"), "recognise"],
    }
    done = subprocess.run([engine], input=json.dumps(request), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
    lines = [line for line in done.stdout.strip().split("\n") if line.strip()]
    answer = json.loads(lines[-1]) if lines else {"event": "nothing"}
    if answer.get("event") != "result":
        return None, str(answer.get("code", answer.get("event")))
    text = (folder / answer["outputs"][0]["file"]).read_text(encoding="utf-8")
    shutil.rmtree(folder, ignore_errors=True)
    return text.split("\f"), f"{answer['stats'].get('ocrPages')} pages read"


def words(text: str) -> list[str]:
    return text.split()


SAMPLES = ROOT / "tests" / "engine" / "reference" / "files"
# (what the row is called, the file, or how the page is made)
PAGES_OF_SAMPLES = [
    ("three pages of a report", "report.pdf"),
    ("four pages of prose", "large-600-pages.pdf"),
    ("two columns and a table", "columns.pdf"),
    ("a record: name, e-mail address, numbers", "customer-letter.pdf"),
]
SENTENCES = [
    ("German", "Ein Café in Zürich: schöne Grüße, Straße, Übergröße, Äpfel und Öl."),
    ("French", "Un café à Paris: garçon, naïve, façade, élève, où, cœur, déjà vu."),
    ("Spanish", "Un señor en España: mañana, niño, corazón, ¿qué tal?, año nuevo."),
    ("Polish", "Zażółć gęślą jaźń: źdźbło, pięć, łódź, święto, mąka."),
    ("Czech", "Příliš žluťoučký kůň úpěl ďábelské ódy."),
    ("English", "The quick brown fox jumps over the lazy dog, 1234567890 times."),
]


def small_print(target: Path) -> None:
    """One sentence in print from 12 down to 5 points, in the serif face every reader has."""
    made = pymupdf.open()
    page = made.new_page(width=595, height=842)
    for index, size in enumerate((12, 10, 8, 7, 6, 5)):
        page.insert_text((72, 78 + 30 * index), f"Print of {size} points: the committee approved the proposal after a short discussion.", fontsize=size, fontname="tiro")
    made.save(target)
    made.close()


def other_languages(target: Path) -> None:
    """A sentence in each of five other languages and one in English, in a font that has their letters."""
    font = next((ROOT / "public" / "engine").glob("NotoSans-Regular-*.ttf"))
    made = pymupdf.open()
    page = made.new_page(width=595, height=842)
    for index, (_, sentence) in enumerate(SENTENCES):
        page.insert_text((72, 90 + 30 * index), sentence, fontsize=12, fontname="noto", fontfile=str(font))
    made.save(target)
    made.close()
    read_back = pymupdf.open(target)[0].get_text("text")
    missing = [sentence for _, sentence in SENTENCES if sentence not in read_back]
    if missing:
        raise SystemExit(f"the page of other languages does not hold its sentences as they were written: {missing}")


def counted(engine: str, source_path: Path, work: Path) -> dict:
    source = pymupdf.open(source_path)
    wanted = [words(page.get_text("text")) for page in list(source)[:PAGES]]
    total = sum(len(page) for page in wanted)
    row = {"file": source_path.name, "pages": len(wanted), "words": total, "resolutions": {}}
    for resolution in RESOLUTIONS:
        scan = work / f"{source_path.stem}-{resolution.replace(', ', '-')}.pdf"
        scan_of(source, resolution, scan)
        pages, said = recognised(engine, scan)
        if pages is None:
            row["resolutions"][str(resolution)] = {"answer": said}
            continue
        right = 0
        read = 0
        right_whatever_the_case = 0
        for index, page in enumerate(wanted):
            got = words(pages[index]) if index < len(pages) else []
            read += len(got)
            right += sum((Counter(page) & Counter(got)).values())
            right_whatever_the_case += sum((Counter(word.lower() for word in page) & Counter(word.lower() for word in got)).values())
        row["resolutions"][str(resolution)] = {
            "wordsRead": read,
            "wordsRight": right,
            "shareOfTheWordsOfThePage": round(right / max(1, total), 4),
            "shareOfWhatWasRead": round(right / max(1, read), 4),
            "shareWhateverTheCase": round(right_whatever_the_case / max(1, total), 4),
            "scanBytes": scan.stat().st_size,
        }
    return row


def by_language(engine: str, work: Path) -> list[dict]:
    """The page of other languages again, sentence by sentence: a clean scan at 300 dots per inch."""
    rows = []
    for language, sentence in SENTENCES:
        single = work / f"sentence-{language.lower()}.pdf"
        font = next((ROOT / "public" / "engine").glob("NotoSans-Regular-*.ttf"))
        made = pymupdf.open()
        made.new_page(width=595, height=842).insert_text((72, 90), sentence, fontsize=12, fontname="noto", fontfile=str(font))
        made.save(single)
        made.close()
        scan = work / f"sentence-{language.lower()}-scan.pdf"
        scan_of(pymupdf.open(single), "300", scan)
        pages, said = recognised(engine, scan)
        got = words(pages[0]) if pages else []
        wanted = words(sentence)
        rows.append({"language": language, "words": len(wanted), "wordsRight": sum((Counter(wanted) & Counter(got)).values()), "read": " ".join(got) if pages else said})
    return rows


def main() -> None:
    arguments = sys.argv[1:]
    target = ROOT / "docs" / "verification" / "phase-3c" / "recognised-text.json"
    if "--json" in arguments:
        place = arguments.index("--json")
        target = Path(arguments[place + 1])
        del arguments[place : place + 2]
    engine = arguments[0] if arguments else str(ROOT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if sys.platform == "win32" else "paperloom-engine"))
    work = Path(tempfile.mkdtemp(prefix="recognition-scans-"))
    small_print(work / "small-print.pdf")
    other_languages(work / "other-languages.pdf")
    sources = [(label, SAMPLES / name) for label, name in PAGES_OF_SAMPLES]
    sources += [("print from 12 down to 5 points", work / "small-print.pdf"), ("German, French, Spanish, Polish, Czech, and a sentence in English", work / "other-languages.pdf")]
    rows = []
    print(f"{'pages':<66} {'words':>5} " + " ".join(f"{resolution:>10}" for resolution in RESOLUTIONS))
    for label, path in sources:
        row = {"what": label, **counted(engine, path, work)}
        rows.append(row)
        cells = " ".join(f"{row['resolutions'][resolution].get('wordsRight', row['resolutions'][resolution].get('answer')):>10}" for resolution in RESOLUTIONS)
        print(f"{label:<66} {row['words']:>5} {cells}", flush=True)
    languages = by_language(engine, work)
    for entry in languages:
        print(f"  {entry['language']:<8} {entry['wordsRight']} of {entry['words']}: {entry['read']}")
    shutil.rmtree(work, ignore_errors=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    record = {"reader": "tesseract-wasm 0.11.0 (Tesseract 5.3.0), English", "pagesOfEachFile": PAGES, "resolutions": list(RESOLUTIONS), "rows": rows, "sentenceBySentenceAt300": languages}
    target.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
