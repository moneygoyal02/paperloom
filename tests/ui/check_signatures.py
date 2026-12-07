"""Lets pyHanko judge the digital signatures of a result of the browser tests.

    python tests/ui/check_signatures.py <file> [password] [original]

pyHanko reads the PDF with its own reader and checks every signature with the Python
cryptography library: two programs that had no part in making it. Prints one JSON object:

``signatures``  one entry for every signature of the file, in the order they were made:

    ``field``         the name of its field
    ``intact``        the bytes the signature covers are the bytes that were signed
    ``valid``         the signature was made with the key of the certificate it carries
    ``trusted``       ... and that certificate leads to one the judge was told to trust: the
                      certificate at the top of what the signature itself brings. The
                      certificates of these tests are made for them; nobody else trusts them.
    ``covers``        what the signed bytes are: ``ENTIRE_FILE`` for the last signature of a
                      file, ``ENTIRE_REVISION`` for one that was added to since
    ``changedSince``  what was done to the file after this signature, as the judge classifies
                      it: ``NONE``, ``LTA_UPDATES``, ``FORM_FILLING`` (which is where another
                      signature belongs), ``ANNOTATIONS`` or ``OTHER``
    ``allowed``       whether that is within what this signature allows
    ``certifies``     what a certifying signature allows after it (``NO_CHANGES``,
                      ``FILL_FORMS``, ``ANNOTATE``), or nothing for an ordinary one
    ``signer``        the name in the certificate
    ``says``          what the signature says of itself: name, reason, location and time
    ``how``           the kind of key and the checksum

``startsWithOriginal``  with ``original``: whether the result begins with the bytes of that
                        file - a signature that was added to a file as it came.
"""

from __future__ import annotations

import json
import sys
import warnings
from pathlib import Path

from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext


def text_of(value: object) -> str | None:
    return None if value is None else str(value)


def judge(signature) -> dict[str, object]:
    signer = signature.signer_cert
    brought = [signer, *signature.other_embedded_certs]
    # The top of what the signature brings: a certificate that was issued by itself, or, where
    # none is, the signer's own.
    tops = [certificate for certificate in brought if certificate.subject == certificate.issuer] or [signer]
    context = ValidationContext(trust_roots=tops, other_certs=[certificate for certificate in brought if certificate not in tops], allow_fetching=False)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        status = validate_pdf_signature(signature, context)
    said = signature.sig_object
    level = signature.docmdp_level
    return {
        "field": signature.field_name,
        "intact": bool(status.intact),
        "valid": bool(status.valid),
        "trusted": bool(status.trusted),
        "covers": status.coverage.name if status.coverage is not None else None,
        "changedSince": status.modification_level.name if status.modification_level is not None else None,
        "allowed": None if status.docmdp_ok is None else bool(status.docmdp_ok),
        "certifies": level.name if level is not None else None,
        "signer": signer.subject.native.get("common_name"),
        "subject": signer.subject.human_friendly,
        "certificates": len(brought),
        "says": {
            "name": text_of(said.get("/Name")),
            "reason": text_of(said.get("/Reason")),
            "location": text_of(said.get("/Location")),
            "time": text_of(said.get("/M")),
            "kind": text_of(said.get("/SubFilter")),
        },
        "how": {"key": status.pkcs7_signature_mechanism, "checksum": status.md_algorithm},
    }


def main() -> None:
    path = Path(sys.argv[1])
    password = sys.argv[2] if len(sys.argv) > 2 else ""
    original = sys.argv[3] if len(sys.argv) > 3 else ""
    found: dict[str, object] = {}
    with open(path, "rb") as handle:
        reader = PdfFileReader(handle, strict=False)
        if reader.encrypted:
            reader.decrypt(password)
        found["signatures"] = [judge(signature) for signature in reader.embedded_signatures]
    if original:
        found["startsWithOriginal"] = path.read_bytes().startswith(Path(original).read_bytes())
    print(json.dumps(found))


if __name__ == "__main__":
    main()
