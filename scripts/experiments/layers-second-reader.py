"""Readers that had no part in it look at what the tools make of a file with a hidden layer.

    engine/.venv/Scripts/python scripts/experiments/layers-second-reader.py [--json file]

The sample `layers.pdf` of the reference draws, on two of its three pages, a line on a layer the
file shows and a red line on a layer it keeps switched off. Which layers a reader shows is said
once for the whole file, in its catalog, and a tool that makes a document from the pages of
another has to carry that over (local-engine/crates/core/src/pages.rs, merge.rs). Here the
native build of the engine runs Merge PDF, Split PDF, Extract pages, Remove pages and Organize
PDF on the sample, and of every result

- MuPDF (through PyMuPDF) is asked what text it reads on each page, whether the page as it draws
  it has a red pixel - the hidden remark is the only red thing in the sample -, and which layers
  it would offer a reader, with their state;
- qpdf (through pikepdf) is asked whether the file is sound, and its object model is read for
  what the catalog says: the layers, and those the file keeps switched off.

The sample is looked at the same way, as it is and with what it says about layers taken out of
its catalog - which is what four of these tools made of a file until the fault was closed
(docs/16-two-faults-closed.md, section 2). That second look is the control: it shows that this
check sees the hidden layer when nothing hides it. A development tool: MuPDF and qpdf are not
part of the product.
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
FILES = PROJECT / "tests" / "engine" / "reference" / "files"
pymupdf.TOOLS.mupdf_display_errors(False)

HIDDEN = "Draft remarks"
# The jobs, as the cases of the reference ask for them (scripts/engine-check-cases.mjs).
JOBS = [
    ("merge-files-with-a-hidden-layer", "merge-pdf", ["layers.pdf", "report.pdf", "layers.pdf"], {}),
    ("split-a-file-with-a-hidden-layer", "split-pdf", ["layers.pdf"], {"mode": "each"}),
    ("remove-a-page-of-a-file-with-a-hidden-layer", "remove-pages", ["layers.pdf"], {"pages": "1"}),
    ("extract-pages-with-a-hidden-layer-apart", "extract-pages", ["layers.pdf"], {"pages": "2, 3", "separate": True}),
    ("extract-pages-with-a-hidden-layer-into-one-file", "extract-pages", ["layers.pdf"], {"pages": "2, 3"}),
    (
        "organize-files-with-a-hidden-layer",
        "organize-pdf",
        ["layers.pdf", "report.pdf"],
        {"pages": [{"source": 1, "page": 1}, {"source": 0, "page": 2}, {"source": 0, "page": 1, "rotate": 90}]},
    ),
    ("organize-within-a-file-with-a-hidden-layer", "organize-pdf", ["layers.pdf"], {"pages": [{"source": 0, "page": 2}, {"source": 0, "page": 1}]}),
]


def run(tool: str, files: list[str], options: dict, folder: Path) -> list[Path]:
    request = {
        "tool": tool,
        "options": options,
        "outputDir": str(folder),
        "seed": "second-reader",
        "inputs": [{"path": str(FILES / name), "name": name, "password": None} for name in files],
    }
    done = subprocess.run([str(ENGINE)], input=json.dumps(request).encode("utf-8"), capture_output=True, timeout=300)
    lines = done.stdout.decode("utf-8", "replace").strip().splitlines()
    answer = json.loads(lines[-1]) if lines else {"event": "error", "code": "CRASH"}
    if answer.get("event") != "result":
        raise SystemExit(f"{tool}: the engine answered {answer}")
    return [folder / output["file"] for output in answer["outputs"]]


def red_pixels(page: pymupdf.Page) -> int:
    picture = page.get_pixmap(dpi=72, alpha=False)
    samples = picture.samples
    return sum(1 for offset in range(0, len(samples), picture.n) if samples[offset] > 150 and samples[offset + 1] < 90 and samples[offset + 2] < 90)


def catalog_says(path: Path) -> dict:
    """The layers of the catalog and those of them it keeps switched off, read with qpdf's object model."""
    with pikepdf.open(path) as document:
        problems = [str(problem) for problem in document.check_pdf_syntax()]
        properties = document.Root.get("/OCProperties")
        if properties is None:
            return {"statement": False, "layers": [], "switchedOff": [], "qpdfProblems": problems}
        groups = list(properties.get("/OCGs", []))
        default = properties.get("/D", pikepdf.Dictionary())
        off = list(default.get("/OFF", []))
        if str(default.get("/BaseState", "/ON")) == "/OFF":
            shown = [group.objgen for group in default.get("/ON", [])]
            off = [group for group in groups if group.objgen not in shown]
        return {
            "statement": True,
            "layers": [str(group.Name) for group in groups],
            "switchedOff": [str(group.Name) for group in off],
            "listedForAReader": len(list(default.get("/Order", []))),
            "qpdfProblems": problems,
        }


def look(path: Path) -> dict:
    document = pymupdf.open(path)
    pages = [{"text": [line for line in page.get_text().split("\n") if line.strip()], "redPixels": red_pixels(page)} for page in document]
    offered = [{"name": entry["text"], "on": bool(entry["on"])} for entry in document.layer_ui_configs()]
    return {"catalog": catalog_says(path), "offeredByMuPDF": offered, "pages": pages}


def shows_the_hidden_layer(facts: dict) -> list[int]:
    return [index + 1 for index, page in enumerate(facts["pages"]) if page["redPixels"] > 0 or any("Draft remark" in line for line in page["text"])]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--json", type=Path, help="write the record to this file")
    arguments = parser.parse_args()
    if not ENGINE.exists():
        raise SystemExit(f"{ENGINE} is missing: build the native engine first (cargo build --release -p paperloom-cli).")

    work = Path(tempfile.mkdtemp(prefix="layers-"))
    failed: list[str] = []
    try:
        sample = FILES / "layers.pdf"
        bare = work / "layers-without-its-statement.pdf"
        with pikepdf.open(sample) as document:
            del document.Root["/OCProperties"]
            document.save(bare)
        record: dict = {
            "what": "What MuPDF and qpdf make of the results of Merge PDF, Split PDF, Extract pages, Remove pages and Organize PDF on a file with a hidden layer (scripts/experiments/layers-second-reader.py).",
            "readers": f"PyMuPDF {pymupdf.__version__} (MuPDF {pymupdf.mupdf_version}), pikepdf {pikepdf.__version__} (qpdf {pikepdf.__libqpdf_version__})",
            "engine": "the native build of local-engine, whose results the WebAssembly build has to give byte for byte (tests/engine/reference)",
            "sample": {"asItIs": look(sample), "withoutWhatItSaysAboutLayers": look(bare)},
            "jobs": {},
        }
        if shows_the_hidden_layer(record["sample"]["asItIs"]):
            failed.append("the sample as it is shows its hidden layer in MuPDF")
        if not shows_the_hidden_layer(record["sample"]["withoutWhatItSaysAboutLayers"]):
            failed.append("the control: without its statement the sample shows no hidden layer - this check would see nothing")

        for name, tool, files, options in JOBS:
            folder = work / name
            folder.mkdir()
            results = {}
            for path in run(tool, files, options, folder):
                facts = look(path)
                results[path.name] = facts
                uses_layers = any(any("Final wording" in line for line in page["text"]) for page in facts["pages"])
                shown = shows_the_hidden_layer(facts)
                if shown:
                    failed.append(f"{name}, {path.name}: the hidden layer shows on page {shown}")
                if uses_layers and HIDDEN not in facts["catalog"]["switchedOff"]:
                    failed.append(f"{name}, {path.name}: uses layers and does not keep the hidden one switched off")
                if uses_layers and any(entry["name"] == HIDDEN and entry["on"] for entry in facts["offeredByMuPDF"]):
                    failed.append(f"{name}, {path.name}: MuPDF would offer the hidden layer switched on")
                if not uses_layers and facts["catalog"]["statement"]:
                    failed.append(f"{name}, {path.name}: says something about layers though none of its pages uses one")
                if facts["catalog"]["qpdfProblems"]:
                    failed.append(f"{name}, {path.name}: {facts['catalog']['qpdfProblems']}")
            record["jobs"][name] = {"tool": tool, "files": files, "options": options, "results": results}
            pages = sum(len(facts["pages"]) for facts in results.values())
            with_statement = sum(1 for facts in results.values() if facts["catalog"]["statement"])
            print(f"{name}: {len(results)} result(s), {pages} page(s), {with_statement} with a statement about layers, hidden layer shown on {sum(len(shows_the_hidden_layer(facts)) for facts in results.values())}")
        control = record["sample"]["withoutWhatItSaysAboutLayers"]
        print(f"control (the sample without its statement): red pixels {[page['redPixels'] for page in control['pages']]}")
        record["verdict"] = "as expected" if not failed else failed
        if arguments.json:
            arguments.json.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    for line in failed:
        print("FAILED:", line)
    print("as expected" if not failed else f"{len(failed)} finding(s)")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
