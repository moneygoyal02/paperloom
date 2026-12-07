"""Writes the generated sample documents to a folder for the HTTP and browser tests.

Not collected by default (the name does not start with ``test_``). Run it with:

    SAMPLES_DIR=/some/folder python -m pytest tests/export_samples.py -q
"""

from __future__ import annotations

import os
import shutil
from pathlib import Path


def test_export_samples(
    text_pdf,
    revised_pdf,
    second_pdf,
    mixed_pdf,
    large_pdf,
    photo_pdf,
    scanned_pdf,
    encrypted_pdf,
    restricted_pdf,
    truncated_pdf,
    broken_xref_pdf,
    garbage_pdf,
    fake_pdf,
    rotated_pdf,
    form_pdf,
    annotated_pdf,
    table_pdf,
    sensitive_pdf,
    images,
    signature_png,
    docx_file,
    xlsx_file,
    csv_file,
    pptx_file,
    epub_file,
    txt_file,
    html_file,
    certificate,
):
    target = Path(os.environ.get("SAMPLES_DIR") or Path(__file__).resolve().parents[2] / "tests" / ".tmp" / "samples")
    target.mkdir(parents=True, exist_ok=True)
    files = [
        text_pdf,
        revised_pdf,
        second_pdf,
        mixed_pdf,
        large_pdf,
        photo_pdf,
        scanned_pdf,
        encrypted_pdf,
        restricted_pdf,
        truncated_pdf,
        broken_xref_pdf,
        garbage_pdf,
        fake_pdf,
        rotated_pdf,
        form_pdf,
        annotated_pdf,
        table_pdf,
        sensitive_pdf,
        signature_png,
        docx_file,
        xlsx_file,
        csv_file,
        pptx_file,
        epub_file,
        txt_file,
        html_file,
        certificate["p12"],
        certificate["pem"],
        *images.values(),
    ]
    for path in files:
        shutil.copyfile(path, target / Path(path).name)
    assert len(list(target.iterdir())) >= len(files) - 1
