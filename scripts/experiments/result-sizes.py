"""Size of the results: today's server engine (Python) against the native build of the local engine (Rust).

Run from the engine folder with its virtual environment, after `cargo build --release` in local-engine.
The input is the sample files of the engine check, tests/engine/reference/files:

    cd engine
    .venv/Scripts/python.exe ../scripts/experiments/result-sizes.py      (Windows)
    .venv/bin/python ../scripts/experiments/result-sizes.py              (elsewhere)

Prints a table and writes docs/verification/phase-2a/result-sizes.json. The same pages and the same
text do not mean the same size; this comparison found that the local engine wrote pictures that
are stored without compression as they were (docs/10-phase-2-verification.md, section 5.8).
"""

import json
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


def python_engine(tool: str, names: list[str], options: dict, folder: Path) -> list[int]:
    runner = conftest.Runner(folder / "python")
    result = runner.run(tool, [SAMPLES / name for name in names], options)
    return [path.stat().st_size for path in result.paths]


def rust_engine(tool: str, names: list[str], options: dict, folder: Path) -> list[int]:
    out = folder / "rust"
    payload = {"tool": tool, "options": options, "outputDir": str(out), "seed": "sizes", "inputs": [{"path": str(SAMPLES / name), "name": name} for name in names]}
    completed = subprocess.run([str(BINARY)], input=json.dumps(payload).encode(), capture_output=True, check=False)
    answer = json.loads(completed.stdout.decode().strip().splitlines()[-1])
    return [entry["size"] for entry in answer["outputs"]]


JOBS = [
    ("protect-pdf", ["report.pdf"], {"password": "x"}),
    ("protect-pdf", ["mixed-sizes.pdf"], {"password": "x"}),
    ("protect-pdf", ["large-600-pages.pdf"], {"password": "x"}),
    ("protect-pdf", ["photos.pdf"], {"password": "x"}),
    ("protect-pdf", ["scanned.pdf"], {"password": "x"}),
    ("merge-pdf", ["report.pdf", "appendix.pdf"], {}),
    ("merge-pdf", ["large-600-pages.pdf", "mixed-sizes.pdf"], {}),
    ("merge-pdf", ["photos.pdf", "scanned.pdf"], {}),
    ("jpg-to-pdf", ["landscape.jpg", "phone-photo.jpg"], {}),
    ("png-to-pdf", ["logo.png", "picture.webp", "banner.gif", "fax.tiff"], {}),
]

rows = []
print(f"{'job':<58} {'input':>10} {'python':>10} {'rust':>10}  rust/python")
for tool, names, options in JOBS:
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch)
        before = sum((SAMPLES / name).stat().st_size for name in names)
        first = sum(python_engine(tool, names, options, folder))
        second = sum(rust_engine(tool, names, options, folder))
        rows.append({"tool": tool, "files": names, "options": options, "inputBytes": before, "serverEngineBytes": first, "localEngineBytes": second})
        print(f"{tool + ' ' + ' + '.join(names):<58} {before:>10,} {first:>10,} {second:>10,}  {second / first:6.2f}")

target = ROOT / "docs" / "verification" / "phase-2a" / "result-sizes.json"
target.write_text(json.dumps({"note": "Size of the results: today's server engine (Python) and the native build of the local engine (Rust), same input files.", "rows": rows}, indent=2) + "\n", encoding="utf-8", newline="\n")
