"""Words set with ligatures must be found, removed and extracted like any other text.

Many programs set "fi", "fl", "ff", "ffi" and "ffl" as a single glyph and expose it as
one character (U+FB00 to U+FB04). MuPDF passes those through unless told otherwise, and
then a search for "office" does not find "o\ufb03ce". For a redaction tool that means a
word the user asked to remove stays in the file.
"""

from __future__ import annotations

from pathlib import Path

import pymupdf
import pytest

from conftest import open_checked

LIGATURE_CHARACTERS = "\ufb00\ufb01\ufb02\ufb03\ufb04"


def _raw_text(path: Path) -> str:
    """Text exactly as stored on the pages (ligatures not expanded)."""
    document = open_checked(path)
    text = "\n".join(page.get_text("text") for page in document)
    document.close()
    return text


def story_to_pdf(markup: str, output: Path, width: float, height: float, margin: float) -> None:
    """Set a few paragraphs with the typesetter of MuPDF, which uses the ligatures of its fonts."""
    story = pymupdf.Story(html=markup)
    writer = pymupdf.DocumentWriter(str(output))
    more = 1
    while more:
        device = writer.begin_page(pymupdf.Rect(0, 0, width, height))
        more, _ = story.place(pymupdf.Rect(margin, margin, width - margin, height - margin))
        story.draw(device)
        writer.end_page()
    writer.close()


@pytest.fixture(scope="module")
def ligature_pdf(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("ligatures") / "office-notes.pdf"
    markup = (
        "<html><body><h1>Kickoff Meeting</h1>"
        "<p>The office staff took the first flight. Waffles and coffee were served.</p>"
        "<p>Write to office@affairs.example for details.</p></body></html>"
    )
    story_to_pdf(markup, path, 595, 842, 40)
    stored = _raw_text(path)
    assert "\ufb03" in stored and "\ufb01" in stored and "\ufb04" in stored, "the sample must really contain ligature characters"
    assert "office" not in stored
    return path


def test_search_finds_words_set_with_ligatures(run, ligature_pdf):
    found = run.inspect("search", ligature_pdf, {"terms": ["office", "first flight", "Kickoff", "coffee"], "patterns": ["email"]})
    texts = [match["text"].lower() for match in found["matches"]]
    for term in ("office", "first flight", "kickoff", "coffee"):
        assert term in texts, f"“{term}” was not found: {texts}"
    assert any(match["kind"] == "email" and match["text"] == "office@affairs.example" for match in found["matches"]), texts


def test_redaction_by_phrase_removes_words_set_with_ligatures(run, ligature_pdf):
    result = run.run("redact-pdf", [ligature_pdf], {"terms": ["office"], "removeMetadata": False})
    assert result.stats["redactions"] == 2  # "office staff" and the e-mail address
    stored = _raw_text(result.path)
    assert "\ufb03" not in stored, "the glyph that stands for “ffi” is still on the page"
    assert "sta\ufb00" in stored and "\ufb01rst" in stored, "words that were not asked for stay"


def test_redaction_covers_a_ligature_when_the_match_starts_inside_it(run, ligature_pdf):
    # "les and" begins with the last letter of the glyph that stands for "ffl" in "Waffles".
    result = run.run("redact-pdf", [ligature_pdf], {"terms": ["les and"], "removeMetadata": False})
    stored = _raw_text(result.path)
    assert "\ufb04" not in stored, "part of the matched text is still readable inside the ligature glyph"
    assert "co\ufb00ee" in stored


def test_pattern_redaction_sees_through_ligatures(run, ligature_pdf):
    result = run.run("redact-pdf", [ligature_pdf], {"patterns": ["email"], "removeMetadata": False})
    stored = _raw_text(result.path)
    assert "@" not in stored and "example" not in stored
    assert stored.count("\ufb03") == 1, "the other “office” is not part of the address and stays"


def test_highlighting_a_phrase_set_with_ligatures(run, ligature_pdf):
    result = run.run("highlight-text", [ligature_pdf], {"searches": [{"text": "first flight"}, {"text": "Kickoff"}]})
    assert result.stats["searchMatches"] == 2
    document = open_checked(result.path)
    assert sum(1 for _ in document[0].annots()) == 2
    document.close()


def test_extracted_text_contains_ordinary_letters(run, ligature_pdf):
    text = run.run("pdf-to-txt", [ligature_pdf]).path.read_text(encoding="utf-8")
    assert "The office staff took the first flight. Waffles and coffee were served." in " ".join(text.split())
    assert not any(character in text for character in LIGATURE_CHARACTERS)

    page = run.run("pdf-to-html", [ligature_pdf], {"mode": "flow"}).path.read_text(encoding="utf-8")
    assert "office staff" in page and not any(character in page for character in LIGATURE_CHARACTERS)


def test_comparison_treats_a_ligature_and_its_letters_as_the_same_text(run, ligature_pdf, tmp_path):
    plain = tmp_path / "plain.pdf"
    document = pymupdf.open()
    page = document.new_page(width=595, height=842)
    page.insert_text((40, 70), "Kickoff Meeting", fontsize=20)
    page.insert_text((40, 110), "The office staff took the first flight. Waffles and coffee were served.", fontsize=11)
    page.insert_text((40, 140), "Write to office@affairs.example for details.", fontsize=11)
    document.save(str(plain))
    document.close()
    assert not any(character in _raw_text(plain) for character in LIGATURE_CHARACTERS)

    result = run.run("compare-pdf", [ligature_pdf, plain], {"mode": "text"})
    assert result.stats["identical"] is True, result.stats["changes"]
