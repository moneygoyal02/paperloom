"""The second reader of the browser tests (tests/ui/inspect_pdf.py) must itself be right.

The browser tests take a result out of the tab and ask this reader - MuPDF, which is not the
engine - what is in it: its pages, where a phrase stands, the fields of a form. A reader that
answered wrongly would let a fault through, or report one that is not there.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from conftest import PROJECT_ROOT

SECOND_READER = PROJECT_ROOT / "tests" / "ui" / "inspect_pdf.py"


def ask(question: str, path: Path, options: dict | None = None, password: str | None = None) -> dict:
    asked = {"ask": question, "path": str(path), "password": password, "options": options or {}}
    completed = subprocess.run([sys.executable, "-X", "utf8", str(SECOND_READER)], input=json.dumps(asked).encode("utf-8"), capture_output=True, timeout=120)
    lines = completed.stdout.decode("utf-8").splitlines()
    assert len(lines) == 1, f"one line with the answer was expected: {lines[:3]} {completed.stderr.decode('utf-8', 'replace')[:300]}"
    return json.loads(lines[0])


def test_what_a_file_is(text_pdf, rotated_pdf, mixed_pdf):
    info = ask("info", text_pdf)
    assert info["pages"] == 3 and info["metadata"]["Author"] == "Dana Whitfield" and info["bookmarks"] == 3 and info["hasText"] is True
    assert info["pageSizes"][0] == [595.28, 841.89, 0] and info["encrypted"] is False and info["formFields"] == 0
    assert [size[2] for size in ask("info", rotated_pdf)["pageSizes"]] == [0, 90, 180, 270]
    assert ask("info", mixed_pdf)["pages"] == 12


def test_a_protected_file_needs_its_password(encrypted_pdf):
    assert ask("info", encrypted_pdf)["error"]["code"] == "PASSWORD_REQUIRED"
    assert ask("info", encrypted_pdf, password="not-it")["error"]["code"] == "WRONG_PASSWORD"
    opened = ask("info", encrypted_pdf, password="s3cret!")
    assert opened["pages"] == 3 and opened["encrypted"] is True


def test_what_is_no_pdf_is_said_to_be_none(garbage_pdf, fake_pdf, tmp_path):
    for path in (garbage_pdf, fake_pdf, tmp_path / "gone.pdf"):
        assert ask("info", path)["error"]["code"] == "CORRUPT_FILE"
    assert ask("anything-else", fake_pdf)["error"]["code"] == "INVALID_OPTIONS"


def test_where_phrases_and_patterns_stand(sensitive_pdf, text_pdf):
    found = ask("search", sensitive_pdf, {"patterns": ["email", "phone", "card", "ssn"], "terms": ["dana whitfield"]})
    kinds = {match["kind"] for match in found["matches"]}
    assert {"email", "phone", "card", "ssn", "text"} <= kinds and found["hasText"] is True and found["truncated"] is False
    for match in found["matches"]:
        x, y, width, height = match["rect"]
        assert match["page"] >= 1 and 0 <= x <= 1 and 0 <= y <= 1 and 0 < width <= 1 and 0 < height <= 1
    assert ask("search", text_pdf, {"terms": ["no such phrase anywhere"]})["matches"] == []
    assert ask("search", text_pdf, {})["error"]["code"] == "INVALID_OPTIONS"


def test_the_fields_of_a_form(form_pdf, text_pdf):
    form = ask("form-fields", form_pdf)
    assert form["pages"] >= 1 and form["xfa"] is False
    kinds = {field["type"] for field in form["fields"]}
    assert {"text", "checkbox"} <= kinds
    assert all(field["name"] and 0 <= field["rect"][0] <= 1 and 0 <= field["rect"][1] <= 1 for field in form["fields"])
    assert ask("form-fields", text_pdf)["fields"] == []
