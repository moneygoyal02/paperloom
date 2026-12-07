"""Writes the samples of Linearize PDF for the engine check.

    engine/.venv/Scripts/python scripts/make-web-view-samples.py <report.pdf> <target folder> [--only <name> ...]

Linearize PDF hands a file to qpdf as it came, and says of every file whether it was arranged
for fast web view already. Three files show the three answers there are besides "no":

    linearized.pdf               the report, arranged by qpdf itself (through pikepdf - the program
                                 as its authors build it, not the one a browser fetches)
    linearized-and-added-to.pdf  the same file with a change added at its end, as a program adds
                                 one that does not write the file again: it still says at its
                                 beginning that it is arranged, and for which length - which is
                                 not its length any more. Such a file is not arranged.
    small-fault.pdf              the report with the end of its first object missing: a fault
                                 qpdf remarks, puts right, and writes its result in spite of

The samples are written once and then kept (scripts/make-engine-reference.mjs). The first one
is the same file on every run - its identifier is made from its content -, the others follow
from it and from the report byte by byte.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pikepdf


def linearized(source: Path, target: Path) -> None:
    with pikepdf.open(source) as pdf:
        pdf.save(target, linearize=True, deterministic_id=True)
    with pikepdf.open(target) as check:
        assert check.is_linearized and len(check.pages) == len(pikepdf.open(source).pages)


def added_to(arranged: Path, target: Path) -> None:
    """One more object and one more table of objects at the end: what is called an incremental update."""
    data = arranged.read_bytes()
    with pikepdf.open(arranged) as pdf:
        size = int(pdf.trailer.Size)
        root = pdf.trailer.Root.objgen
        identifier = bytes(pdf.trailer.ID[0]).hex().upper()
    previous = int(re.findall(rb"startxref\s+(\d+)", data)[-1])
    body = bytearray(data)
    if not body.endswith(b"\n"):
        body += b"\n"
    position = len(body)
    body += f"{size} 0 obj\n<< /Producer (added after the file was arranged) >>\nendobj\n".encode()
    table = len(body)
    body += f"xref\n{size} 1\n{position:010d} 00000 n \n".encode()
    body += f"trailer\n<< /Size {size + 1} /Root {root[0]} {root[1]} R /Info {size} 0 R /Prev {previous} /ID [<{identifier}> <{identifier}>] >>\n".encode()
    body += f"startxref\n{table}\n%%EOF\n".encode()
    target.write_bytes(bytes(body))
    with pikepdf.open(target) as check:
        assert not check.is_linearized, "a file that was added to is not arranged any more"
        assert str(check.docinfo.Producer) == "added after the file was arranged"
        assert len(check.pages) == len(pikepdf.open(arranged).pages)


def small_fault(source: Path, target: Path) -> None:
    data = source.read_bytes()
    position = data.index(b"endobj")
    target.write_bytes(data[:position] + b" " * len(b"endobj") + data[position + len(b"endobj"):])


def main() -> None:
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    only = sys.argv[sys.argv.index("--only") + 1:] if "--only" in sys.argv else None
    target.mkdir(parents=True, exist_ok=True)
    wanted = lambda name: only is None or name in only  # noqa: E731
    arranged = target / "linearized.pdf"
    if wanted("linearized.pdf") or (wanted("linearized-and-added-to.pdf") and not arranged.exists()):
        linearized(source, arranged)
        print(f"wrote {arranged}")
    if wanted("linearized-and-added-to.pdf"):
        added_to(arranged, target / "linearized-and-added-to.pdf")
        print(f"wrote {target / 'linearized-and-added-to.pdf'}")
    if wanted("small-fault.pdf"):
        small_fault(source, target / "small-fault.pdf")
        print(f"wrote {target / 'small-fault.pdf'}")


if __name__ == "__main__":
    main()
