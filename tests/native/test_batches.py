"""Several files in one task.

Every tool that takes more than one file and works on them one by one must give
each file its own result: the right number of outputs, named after their source,
valid, and with the content of the right source (no mix-up, nothing overwritten).
"""

from __future__ import annotations

import shutil
import unicodedata
from pathlib import Path

import pytest

from conftest import open_checked

# Tool -> options. Each one runs on report.pdf (3 pages, "Alpha page n") and
# mixed-sizes.pdf (12 pages, "Mixed page n") in a single task.
PDF_BATCH_TOOLS: dict[str, dict] = {
    "rotate-pdf": {"angle": 90},
    "add-page-numbers": {},
    "add-watermark": {"type": "text", "text": "BATCH"},
    "compress-pdf": {},
    "flatten-pdf": {"rasterize": True},
    "remove-metadata": {},
    "pdf-to-jpg": {},
    "pdf-to-png": {},
    "pdf-to-html": {},
    "pdf-to-txt": {},
    "protect-pdf": {"password": "pw"},
    "change-permissions": {"ownerPassword": "pw"},
}

SOURCES = {"report": ("Alpha", 3), "mixed-sizes": ("Mixed", 12)}
ONE_OUTPUT_PER_PAGE = {"pdf-to-jpg", "pdf-to-png"}
WITHOUT_TEXT = {"flatten-pdf"} | ONE_OUTPUT_PER_PAGE  # pages that became pictures, and pictures, carry no text


def _text_of(path: Path, password: str | None = None) -> str:
    """The readable text of a result, whatever its format.

    Normalised, because a converter may set "ff" as one ligature glyph: the text is
    the same for a reader, but not for a plain string comparison.
    """
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        document = open_checked(path, password)
        text = "\n".join(page.get_text() for page in document)
        document.close()
        return unicodedata.normalize("NFKC", text)
    return path.read_text(encoding="utf-8", errors="replace")


def _source_of(path: Path) -> str:
    matches = [stem for stem in SOURCES if path.name.startswith(stem)]
    assert len(matches) == 1, f"{path.name} is not named after one of the inputs"
    return matches[0]


@pytest.mark.parametrize("tool", sorted(PDF_BATCH_TOOLS))
def test_every_batch_tool_gives_each_pdf_its_own_result(run, text_pdf, mixed_pdf, tool):
    result = run.run(tool, [text_pdf, mixed_pdf], PDF_BATCH_TOOLS[tool])
    password = "pw" if tool == "protect-pdf" else None

    assert len({path.name.lower() for path in result.paths}) == len(result.paths), "two results share a name"
    by_source: dict[str, list[Path]] = {stem: [] for stem in SOURCES}
    for path in result.paths:
        by_source[_source_of(path)].append(path)

    for stem, (marker, pages) in SOURCES.items():
        outputs = by_source[stem]
        expected = pages if tool in ONE_OUTPUT_PER_PAGE else 1
        assert len(outputs) == expected, f"{tool}: {len(outputs)} results for {stem}, expected {expected}"
        other = next(value[0] for key, value in SOURCES.items() if key != stem)
        for path in outputs:
            if path.suffix == ".pdf":
                document = open_checked(path, password)
                assert document.page_count == pages
                document.close()
            if tool not in WITHOUT_TEXT:
                text = _text_of(path, password)
                assert marker in text, f"{path.name} does not contain the text of {stem}"
                assert other not in text, f"{path.name} contains text of the other file"


def test_batch_results_follow_the_order_of_the_files(run, text_pdf, mixed_pdf, second_pdf):
    result = run.run("rotate-pdf", [mixed_pdf, text_pdf, second_pdf], {"angle": 180})
    assert [path.name.split("-")[0] for path in result.paths] == ["mixed", "report", "appendix"]
    assert [open_checked(path).page_count for path in result.paths] == [12, 3, 2]


# --------------------------------------------------------------------------- conversions to PDF


def test_two_files_with_the_same_name_are_converted_separately(run, txt_file, tmp_path):
    """People pick files from different folders; equal names must not overwrite each other."""
    folder = tmp_path / "another-folder"
    folder.mkdir()
    other = folder / txt_file.name
    other.write_text("Halcyon notes\nSecond line\n", encoding="utf-8")
    assert other.read_bytes() != txt_file.read_bytes()

    result = run.run("txt-to-pdf", [txt_file, other])
    assert len(result.paths) == 2
    assert len({path.name.lower() for path in result.paths}) == 2, "the second result replaced the first"
    first, second = (_text_of(path) for path in result.paths)
    assert "Meeting notes" in first and "Halcyon" not in first
    assert "Halcyon" in second and "Meeting notes" not in second


def test_a_batch_fails_as_a_whole_when_one_file_is_unusable(run, text_pdf, garbage_pdf, tmp_path):
    error = run.fails("rotate-pdf", [text_pdf, garbage_pdf], {"angle": 90})
    assert error.code == "CORRUPT_FILE" and garbage_pdf.name in error.message
    copy = tmp_path / "copy.pdf"
    shutil.copyfile(text_pdf, copy)
    assert len(run.run("rotate-pdf", [text_pdf, copy], {"angle": 90}).paths) == 2
