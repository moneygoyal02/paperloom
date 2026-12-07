"""The reference of the Office conversions: every document of the set, converted by LibreOffice.

    tests/.venv/Scripts/python scripts/experiments/office-reference.py <documents> <folder for the PDFs> [--soffice path]

LibreOffice runs with a profile of its own, made new for every run, whose language and
formats are those of the United States: a workbook that says "thousands with a separator" is
then printed as "1,234,568" whatever the computer is set to - on the development computer
that would be "12,34,568". A development tool (docs/17-phase-4-plan.md, section 5.2):
LibreOffice is not part of the product.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SETTINGS = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Setup/L10N"><prop oor:name="ooSetupSystemLocale" oor:op="fuse"><value>en-US</value></prop></item>
<item oor:path="/org.openoffice.Setup/L10N"><prop oor:name="ooLocale" oor:op="fuse"><value>en-US</value></prop></item>
<item oor:path="/org.openoffice.Office.Linguistic/General"><prop oor:name="DefaultLocale" oor:op="fuse"><value>en-US</value></prop></item>
</oor:items>
"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("documents", type=Path)
    parser.add_argument("target", type=Path)
    # LibreOffice is no part of the project: it is taken from where SOFFICE_PATH or --soffice says, or from the PATH.
    found = os.environ.get("SOFFICE_PATH") or shutil.which("soffice") or shutil.which("libreoffice")
    parser.add_argument("--soffice", type=Path, default=Path(found) if found else None)
    arguments = parser.parse_args()
    if arguments.soffice is None or not arguments.soffice.exists():
        raise SystemExit("LibreOffice was not found. Name its program with --soffice or SOFFICE_PATH (soffice.exe on Windows).")

    documents = sorted(path for path in arguments.documents.iterdir() if path.suffix.lower() in (".docx", ".xlsx", ".pptx", ".ppsx", ".csv"))
    arguments.target.mkdir(parents=True, exist_ok=True)
    profile = Path(tempfile.mkdtemp(prefix="paperloom-office-profile-"))
    try:
        (profile / "user").mkdir()
        (profile / "user" / "registrymodifications.xcu").write_text(SETTINGS, encoding="utf-8")
        started = time.time()
        ran = subprocess.run(
            [
                str(arguments.soffice),
                "--headless",
                "--invisible",
                "--norestore",
                "--nologo",
                "--nodefault",
                "--nolockcheck",
                "--nofirststartwizard",
                f"-env:UserInstallation={profile.as_uri()}",
                "--convert-to",
                "pdf",
                "--outdir",
                str(arguments.target),
                *[str(path) for path in documents],
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=900,
        )
        written = [path for path in documents if (arguments.target / f"{path.stem}.pdf").exists()]
        print(f"{len(written)} of {len(documents)} documents converted by LibreOffice in {time.time() - started:.0f} s")
        for path in documents:
            if path not in written:
                print(f"NOT CONVERTED: {path.name}")
        if ran.returncode != 0 or len(written) != len(documents):
            print(ran.stderr[-800:])
            sys.exit(1)
    finally:
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    main()
