"""Writes locked-unicode.pdf for the engine check: a PDF that another program protected with a
password that is not plain ASCII.

    engine/.venv/Scripts/python scripts/make-unicode-password-sample.py <report.pdf> <target folder>

The local engine prepares such a password with a module of its own (SASLprep, with the Unicode
tables that needs). To check that it opens what other programs write, the sample is made by
qpdf (through pikepdf), not by the engine itself. The result is not the same file on every run -
qpdf draws random values - so the sample is written once and then kept (see
scripts/make-engine-reference.mjs).
"""

from __future__ import annotations

import sys
from pathlib import Path

import pikepdf

PASSWORD = "пароль-密码"


def main() -> None:
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    target.mkdir(parents=True, exist_ok=True)
    with pikepdf.open(source) as pdf:
        pdf.save(target / "locked-unicode.pdf", encryption=pikepdf.Encryption(user=PASSWORD, owner="0wner!", R=6))
    with pikepdf.open(target / "locked-unicode.pdf", password=PASSWORD) as check:
        assert len(check.pages) == len(pikepdf.open(source).pages)
    print(f"wrote {target / 'locked-unicode.pdf'}")


if __name__ == "__main__":
    main()
