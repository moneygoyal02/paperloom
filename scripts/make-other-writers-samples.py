"""Writes the sample files of the engine check that OTHER programs have protected.

    engine/.venv/Scripts/python scripts/make-other-writers-samples.py <report.pdf> <target folder> \
        [--ghostscript <gs program>] [--libreoffice <soffice program>] [--only <name> ...]

The local engine has to open what visitors bring, and visitors bring files from many programs.
Step 2b found that a file protected by MuPDF could not be opened at all: MuPDF writes the
description of the protection into the trailer of the file, where the PDF library did not look
(local-engine/crates/core/src/trailer.rs). These samples keep that from coming back, and add two
more writers:

    locked-by-mupdf.pdf          MuPDF (PyMuPDF), AES-256, protection described inside the trailer
    locked-by-mupdf-streams.pdf  the same with object streams, so the "trailer" is a stream's dictionary
    locked-by-mupdf-aes128.pdf   MuPDF, AES-128
    locked-by-ghostscript.pdf    Ghostscript, RC4 with a 128-bit key (all it writes)
    locked-by-libreoffice.pdf    LibreOffice Writer's PDF export with a password

All open with the password "s3cret!"; where the program takes a second password it is "0wner!".
The files are not the same on every run (each program draws random values), so they are written
once and then kept (scripts/make-engine-reference.mjs).
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

import pikepdf
import pymupdf

OPEN_PASSWORD = "s3cret!"
OWNER_PASSWORD = "0wner!"


def by_mupdf(source: Path, target: Path, **settings: object) -> None:
    document = pymupdf.open(source)
    document.save(target, user_pw=OPEN_PASSWORD, owner_pw=OWNER_PASSWORD, **settings)
    document.close()
    text = target.read_bytes()
    # What these samples are for: the dictionary stands in the trailer itself.
    assert b"/Encrypt<<" in text or b"/Encrypt <<" in text, f"{target.name}: MuPDF did not write the protection into the trailer"


def by_ghostscript(source: Path, target: Path, program: str) -> None:
    subprocess.run(
        [program, "-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=pdfwrite", f"-sOwnerPassword={OWNER_PASSWORD}", f"-sUserPassword={OPEN_PASSWORD}", "-dEncryptionR=3", "-dKeyLength=128", f"-sOutputFile={target}", str(source)],
        check=True,
    )


def by_libreoffice(target: Path, program: str) -> None:
    with tempfile.TemporaryDirectory() as work:
        folder = Path(work)
        (folder / "letter.html").write_text("<html><body><h1>Written by LibreOffice</h1><p>One page, protected with a password when it was exported.</p></body></html>", encoding="utf-8")
        options = {"EncryptFile": {"type": "boolean", "value": "true"}, "DocumentOpenPassword": {"type": "string", "value": OPEN_PASSWORD}}
        subprocess.run(
            [program, f"-env:UserInstallation={(folder / 'profile').as_uri()}", "--headless", "--convert-to", f"pdf:writer_web_pdf_Export:{json.dumps(options, separators=(',', ':'))}", "--outdir", str(folder), str(folder / "letter.html")],
            check=True,
            capture_output=True,
        )
        target.write_bytes((folder / "letter.pdf").read_bytes())


def main() -> None:
    arguments = sys.argv[1:]
    source, folder = Path(arguments[0]), Path(arguments[1])

    def option(name: str) -> str | None:
        return arguments[arguments.index(name) + 1] if name in arguments else None

    only = arguments[arguments.index("--only") + 1 :] if "--only" in arguments else None
    folder.mkdir(parents=True, exist_ok=True)
    makers = {
        "locked-by-mupdf.pdf": lambda target: by_mupdf(source, target, encryption=pymupdf.PDF_ENCRYPT_AES_256),
        "locked-by-mupdf-streams.pdf": lambda target: by_mupdf(source, target, encryption=pymupdf.PDF_ENCRYPT_AES_256, use_objstms=1),
        "locked-by-mupdf-aes128.pdf": lambda target: by_mupdf(source, target, encryption=pymupdf.PDF_ENCRYPT_AES_128),
        "locked-by-ghostscript.pdf": lambda target: by_ghostscript(source, target, option("--ghostscript") or "gs"),
        "locked-by-libreoffice.pdf": lambda target: by_libreoffice(target, option("--libreoffice") or "soffice"),
    }
    for name, make in makers.items():
        if only is not None and name not in only:
            continue
        target = folder / name
        make(target)
        # Another reader than the one that wrote it, and than the one that will be tested, opens it.
        try:
            with pikepdf.open(target):
                raise SystemExit(f"{name} opens without a password")
        except pikepdf.PasswordError:
            pass
        with pikepdf.open(target, password=OPEN_PASSWORD) as check:
            assert len(check.pages) >= 1
        print(f"wrote {target}")


if __name__ == "__main__":
    main()
