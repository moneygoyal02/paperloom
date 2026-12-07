"""Writes the font files of the local engine into public/engine/.

The local engine draws Latin text with the fonts every PDF reader has built in. For other
alphabets it needs real font files, which it cuts down to the characters a job uses:

    NotoSans-Regular, -Bold, -Italic, -BoldItalic   Latin, Greek, Cyrillic    SIL Open Font License 1.1
    DroidSansFallback                               Chinese, Japanese, Korean Apache License 2.0

They are the fonts MuPDF draws the same text with (PyMuPDF and the pymupdf-fonts package ship
them), so that what the tests compare with MuPDF is placed alike. The files are committed; this script
is only needed to write them again, for example after one of those packages has been updated.
Each file carries the first 16 digits of its SHA-256 checksum in its name, like the engine's
modules, and `npm run build:engine` records it in the manifest.

Run it with the Python of the checks (npm run setup:checks):

    tests/.venv/Scripts/python scripts/extract-engine-fonts.py
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pymupdf

TARGET = Path(__file__).resolve().parents[1] / "public" / "engine"

FONTS = [
    ("NotoSans-Regular", "notos"),
    ("NotoSans-Bold", "notosbo"),
    ("NotoSans-Italic", "notosit"),
    ("NotoSans-BoldItalic", "notosbi"),
    ("DroidSansFallback", "cjk"),
]


def main() -> None:
    TARGET.mkdir(parents=True, exist_ok=True)
    for name, code in FONTS:
        data = pymupdf.Font(code).buffer
        assert data[:4] == b"\x00\x01\x00\x00", f"{name} is not a TrueType font"
        checksum = hashlib.sha256(data).hexdigest()
        for stale in TARGET.glob(f"{name}-*.ttf"):
            stale.unlink()
        path = TARGET / f"{name}-{checksum[:16]}.ttf"
        path.write_bytes(data)
        print(f'  {{ name: "{name}", sha256: "{checksum}" }},  // {len(data)} bytes')


if __name__ == "__main__":
    main()
