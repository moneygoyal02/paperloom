"""Looks at a result of the browser tests with two readers that had no part in writing it.

    python tests/ui/check_pdf.py <file> [password]

qpdf (through pikepdf) opens the file and checks its syntax; MuPDF (through PyMuPDF) opens it
without repairing anything and reads its pages. Prints one JSON object with what they found.
"""

from __future__ import annotations

import json
import sys

import pikepdf
import pymupdf

PAGES_READ = 60


def main() -> None:
    path = sys.argv[1]
    password = sys.argv[2] if len(sys.argv) > 2 else ""
    found: dict[str, object] = {"ok": False, "passwordRequired": False}

    try:
        with pikepdf.open(path, password=password) as pdf:
            found["pages"] = len(pdf.pages)
            found["encrypted"] = bool(pdf.is_encrypted)
            found["problems"] = [str(problem) for problem in pdf.check_pdf_syntax()]
            found["details"] = {str(key): str(value) for key, value in (pdf.docinfo or {}).items()}
            found["hasXmp"] = "/Metadata" in pdf.Root
            found["outline"] = len(list(pdf.open_outline().root)) if "/Outlines" in pdf.Root else 0
            if pdf.is_encrypted:
                allow = pdf.allow
                found["encryption"] = {
                    "revision": pdf.encryption.R,
                    "bits": pdf.encryption.bits,
                    "openedAsOwner": bool(pdf.owner_password_matched),
                    "openedAsUser": bool(pdf.user_password_matched),
                    "allow": {name: bool(getattr(allow, name)) for name in ("accessibility", "extract", "modify_annotation", "modify_assembly", "modify_form", "modify_other", "print_lowres", "print_highres")},
                }
    except pikepdf.PasswordError:
        found["passwordRequired"] = True
        print(json.dumps(found))
        return
    except Exception as error:  # the file is not a PDF a strict reader accepts
        found["error"] = f"{type(error).__name__}: {error}"[:300]
        print(json.dumps(found))
        return

    document = pymupdf.open(path, filetype="pdf")
    if document.needs_pass and not document.authenticate(password):
        found["error"] = "MuPDF does not accept the password that qpdf accepted."
        print(json.dumps(found))
        return
    found["repairedByMuPDF"] = bool(document.is_repaired)
    pages = list(document.pages(0, min(document.page_count, PAGES_READ)))
    found["texts"] = [page.get_text("text") for page in pages]
    found["rotations"] = [page.rotation for page in pages]
    # As a reader shows the page: after its rotation.
    found["sizes"] = [[round(page.rect.width, 1), round(page.rect.height, 1)] for page in pages]
    found["images"] = [len(page.get_images(full=True)) for page in pages]
    found["fonts"] = sorted({font[3] for page in pages for font in page.get_fonts(full=True)})
    document.close()
    found["ok"] = not found["problems"] and not found["repairedByMuPDF"]
    print(json.dumps(found))


if __name__ == "__main__":
    main()
