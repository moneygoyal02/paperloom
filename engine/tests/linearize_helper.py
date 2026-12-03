"""Arrange a PDF for fast web view, for the native program of the Rust engine in the tests.

The engine has no helper of its own for this: in a browser it is qpdf compiled to WebAssembly,
a module that is fetched when a visitor asks for fast web view. The native program is handed a
helper by whoever runs it; the tests hand it this one, which uses the same qpdf through pikepdf.

    python linearize_helper.py <file in> <file out> [password]
"""

from __future__ import annotations

import sys

import pikepdf


def main() -> int:
    source, target = sys.argv[1], sys.argv[2]
    password = sys.argv[3] if len(sys.argv) > 3 else ""
    with pikepdf.open(source, password=password) as pdf:
        # A file that is protected stays protected, exactly as it was.
        pdf.save(target, linearize=True, encryption=True if pdf.is_encrypted else False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
