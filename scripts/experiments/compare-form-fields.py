"""Compare what the local engine says about the fields of a form with what the server engine
(MuPDF) says about the same file.

    engine/.venv/Scripts/python scripts/experiments/compare-form-fields.py [--json file]

A page asks an engine which fields a form has before it can show them: their names, kinds and
places, what they hold and what they accept. Both engines are asked about the form samples of
tests/engine/reference/files, and the answers are compared field by field and value by value;
places are equal when they agree to a five-hundredth of the page.

A development tool: MuPDF is not part of the product.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT / "engine"))

from pdfengine.core import EngineError, InputFile, Job  # noqa: E402
from pdfengine.inspection import INSPECTORS  # noqa: E402

ENGINE = Path(os.environ.get("PAPERLOOM_ENGINE_BIN") or PROJECT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine"))
FILES = PROJECT / "tests" / "engine" / "reference" / "files"
SAMPLES = ["form.pdf", "form-kinds.pdf", "form-drawn-by-reader.pdf", "form-xfa.pdf", "report.pdf"]


def asked_locally(name: str) -> dict:
    with tempfile.TemporaryDirectory() as folder:
        payload = {"tool": "form-fields", "options": {}, "outputDir": folder, "inputs": [{"path": str(FILES / name), "name": name, "password": None}]}
        completed = subprocess.run([str(ENGINE)], input=json.dumps(payload).encode("utf-8"), capture_output=True, timeout=120)
        lines = completed.stdout.decode("utf-8", "replace").strip().splitlines()
        answer = json.loads(lines[-1]) if lines else {"event": "error", "code": "CRASH"}
        return answer["stats"] if answer["event"] != "error" else {"refused": answer["code"]}


def asked_on_the_server(name: str) -> dict:
    with tempfile.TemporaryDirectory() as folder:
        job = Job(tool="inspect", inputs=[InputFile(path=FILES / name, name=name, password=None, index=0)], options={}, output_dir=Path(folder) / "out", work_dir=Path(folder) / "work", env={})
        try:
            return INSPECTORS["form-fields"](job)
        except EngineError as error:
            return {"refused": error.code}


def same(one: object, other: object) -> bool:
    if isinstance(one, bool) or isinstance(other, bool):
        return one == other
    if isinstance(one, (int, float)) and isinstance(other, (int, float)):
        return abs(one - other) <= 0.002
    if isinstance(one, list) and isinstance(other, list):
        return len(one) == len(other) and all(same(left, right) for left, right in zip(one, other))
    return one == other


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--json")
    arguments = parser.parse_args()

    records = []
    fields = values = 0
    for name in SAMPLES:
        local, server = asked_locally(name), asked_on_the_server(name)
        record: dict = {"file": name, "fields": {"local": len(local.get("fields", [])), "server": len(server.get("fields", []))}, "differences": []}
        for key in sorted((set(local) | set(server)) - {"fields"}):
            if local.get(key) != server.get(key):
                record["differences"].append({"about": "the form", "what": key, "local": local.get(key), "server": server.get(key)})
        for ours, theirs in zip(local.get("fields", []), server.get("fields", [])):
            fields += 1
            for key in sorted(set(ours) | set(theirs)):
                values += 1
                if not same(ours.get(key), theirs.get(key)):
                    record["differences"].append({"about": ours.get("name"), "what": key, "local": ours.get(key), "server": theirs.get(key)})
        records.append(record)

    different = sum(len(record["differences"]) for record in records)
    print(f"{len(records)} files, {fields} fields, {values} values compared, {different} differ")
    for record in records:
        print(f"  {record['file']}: {record['fields']['local']} fields here, {record['fields']['server']} on the server")
        for difference in record["differences"]:
            print(f"    {difference['about']}, {difference['what']}: {difference['local']!r} here, {difference['server']!r} on the server")
    if arguments.json:
        Path(arguments.json).write_text(json.dumps({"files": records, "fields": fields, "values": values, "differ": different}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
