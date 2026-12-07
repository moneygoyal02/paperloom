"""The program of the engine as it is called, plus behaviour every tool must share on difficult input."""

from __future__ import annotations

import json
import subprocess
import time

import pikepdf
import pymupdf
import pytest

from conftest import open_checked

# --------------------------------------------------------------------------- the program


def _program(program, payload) -> tuple[int, list[dict], str]:
    data = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")
    process = subprocess.run([str(program)], input=data, capture_output=True, timeout=300)
    lines = [line for line in process.stdout.decode("utf-8").splitlines() if line.strip()]
    answers = [json.loads(line) for line in lines]  # every line of standard output must be an answer
    return process.returncode, answers, process.stderr.decode("utf-8", "replace")


def _payload(tool, files, tmp_path, options=None, passwords=None):
    output = tmp_path / "out"
    output.mkdir(exist_ok=True)
    return {
        "tool": tool,
        "inputs": [{"path": str(path), "name": path.name, "password": (passwords or {}).get(index)} for index, path in enumerate(files)],
        "options": options or {},
        "outputDir": str(output),
    }


def test_program_answers_a_job_with_one_line_that_names_its_files(engine_program, tmp_path, text_pdf, second_pdf):
    code, answers, errors = _program(engine_program, _payload("merge-pdf", [text_pdf, second_pdf], tmp_path))
    assert code == 0 and len(answers) == 1 and errors == ""
    result = answers[0]
    assert result["event"] == "result" and result["notes"] == []
    assert result["outputs"] == [{"file": "merged.pdf", "name": "merged.pdf", "size": (tmp_path / "out" / "merged.pdf").stat().st_size, "mime": "application/pdf", "pages": 5}]
    assert result["stats"] == {"pages": 5, "files": 2}
    # What the job took at its largest, for the estimates of the site (src/engine/limits.ts).
    assert result["peakMemory"] > 0


def test_program_reports_errors_with_stable_codes(engine_program, tmp_path, encrypted_pdf, text_pdf):
    code, answers, _ = _program(engine_program, _payload("rotate-pdf", [encrypted_pdf], tmp_path))
    assert code == 2 and answers == [
        {
            "event": "error",
            "code": "PASSWORD_REQUIRED",
            "message": "“locked.pdf” is password protected. Enter its password to continue.",
            "detail": {"file": "locked.pdf", "index": 0},
        }
    ]
    code, answers, _ = _program(engine_program, _payload("no-such-tool", [text_pdf], tmp_path))
    assert code == 2 and answers[-1]["code"] == "INVALID_OPTIONS"
    for not_a_job in (b"this is not json", b"[1, 2]"):
        code, answers, _ = _program(engine_program, not_a_job)
        assert code == 2 and len(answers) == 1 and answers[0]["code"] == "INVALID_OPTIONS"
    code, answers, _ = _program(engine_program, _payload("rotate-pdf", [tmp_path / "gone.pdf"], tmp_path))
    assert code == 3 and answers[-1]["code"] == "INTERNAL"
    assert not any((tmp_path / "out").iterdir()), "a job that was turned down left a file behind"


def test_program_says_nothing_but_its_answer_about_a_damaged_file(engine_program, tmp_path, truncated_pdf):
    code, answers, errors = _program(engine_program, _payload("repair-pdf", [truncated_pdf], tmp_path))
    assert code == 0 and len(answers) == 1 and errors == ""
    assert answers[0]["event"] == "result" and answers[0]["outputs"][0]["name"] == f"{truncated_pdf.stem}-repaired.pdf"


def test_program_takes_names_and_options_in_any_script(engine_program, tmp_path, text_pdf):
    unicode_copy = tmp_path / "Résumé – 履歴書.pdf"
    unicode_copy.write_bytes(text_pdf.read_bytes())
    code, answers, _ = _program(engine_program, _payload("add-watermark", [unicode_copy], tmp_path, {"type": "text", "text": "Entwurf – 草稿"}))
    assert code == 0
    assert answers[-1]["outputs"][0]["name"] == "Résumé – 履歴書-watermarked.pdf"
    assert "草稿" in pymupdf.open(str(tmp_path / "out" / answers[-1]["outputs"][0]["file"]))[0].get_text()


# --------------------------------------------------------------------------- shared behaviour on difficult input

SINGLE_PDF_TOOLS: dict[str, dict] = {
    "split-pdf": {"mode": "each"},
    "remove-pages": {"pages": "1"},
    "extract-pages": {"pages": "1"},
    "organize-pdf": {"pages": [{"source": 0, "page": 1}]},
    "rotate-pdf": {"angle": 90},
    "add-page-numbers": {},
    "add-watermark": {"type": "text", "text": "X"},
    "crop-pdf": {"mode": "margins", "top": 10},
    "compress-pdf": {},
    "optimize-pdf": {},
    "flatten-pdf": {"rasterize": True},
    "remove-metadata": {},
    "pdf-to-jpg": {},
    "pdf-to-png": {},
    "pdf-to-html": {},
    "pdf-to-txt": {},
    "edit-pdf": {"elements": [{"type": "text", "page": 1, "x": 0.1, "y": 0.1, "text": "x"}]},
    "add-text": {"elements": [{"type": "text", "page": 1, "x": 0.1, "y": 0.1, "text": "x"}]},
    "add-shapes": {"elements": [{"type": "rect", "page": 1, "x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}]},
    "draw-on-pdf": {"elements": [{"type": "ink", "page": 1, "strokes": [[[0.1, 0.1], [0.2, 0.2]]]}]},
    "highlight-text": {"elements": [{"type": "highlight", "page": 1, "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.05}]},
    "add-annotations": {"elements": [{"type": "note", "page": 1, "x": 0.1, "y": 0.1, "text": "x"}]},
    "fill-pdf-forms": {"values": {"a": "b"}},
    "protect-pdf": {"password": "pw"},
    "unlock-pdf": {},
    "redact-pdf": {"elements": [{"type": "redact", "page": 1, "x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}]},
    "change-permissions": {"ownerPassword": "pw"},
}


@pytest.mark.parametrize("tool", sorted(SINGLE_PDF_TOOLS))
def test_every_pdf_tool_asks_for_the_password_of_a_protected_file(run, encrypted_pdf, tool):
    error = run.fails(tool, [encrypted_pdf], SINGLE_PDF_TOOLS[tool])
    assert error.code == "PASSWORD_REQUIRED" and "locked.pdf" in error.message
    wrong = run.fails(tool, [encrypted_pdf], SINGLE_PDF_TOOLS[tool], passwords={0: "wrong-password"})
    assert wrong.code == "WRONG_PASSWORD"


@pytest.mark.parametrize("tool", sorted(SINGLE_PDF_TOOLS))
@pytest.mark.parametrize("sample", ["garbage_pdf", "fake_pdf"])
def test_every_pdf_tool_rejects_files_that_are_not_pdfs(run, request, tool, sample):
    error = run.fails(tool, [request.getfixturevalue(sample)], SINGLE_PDF_TOOLS[tool])
    assert error.code == "CORRUPT_FILE"
    assert "Repair PDF" in error.message or "damaged" in error.message


WORKS_ON_SCANS = [name for name in sorted(SINGLE_PDF_TOOLS) if name not in {"fill-pdf-forms", "unlock-pdf", "pdf-to-txt"}]


@pytest.mark.parametrize("tool", WORKS_ON_SCANS)
def test_every_pdf_tool_handles_scanned_documents(run, scanned_pdf, tool):
    result = run.run(tool, [scanned_pdf], SINGLE_PDF_TOOLS[tool])
    for path in result.paths:
        if path.suffix == ".pdf":
            password = "pw" if tool == "protect-pdf" else None
            document = open_checked(path, password)
            assert document.page_count >= 1
            document.close()


PAGE_PRESERVING = ["rotate-pdf", "add-page-numbers", "add-watermark", "compress-pdf", "optimize-pdf", "remove-metadata", "add-text", "protect-pdf"]


@pytest.mark.parametrize("tool", PAGE_PRESERVING)
def test_mixed_page_sizes_survive_processing(run, mixed_pdf, tool):
    options = dict(SINGLE_PDF_TOOLS[tool])
    if tool == "rotate-pdf":
        options["angle"] = 180
    result = run.run(tool, [mixed_pdf], options)
    before = pymupdf.open(str(mixed_pdf))
    after = open_checked(result.path, "pw" if tool == "protect-pdf" else None)
    assert after.page_count == 12
    for old, new in zip(before, after):
        assert abs(old.rect.width - new.rect.width) < 0.5 and abs(old.rect.height - new.rect.height) < 0.5
        assert old.get_text().split("\n")[0] in new.get_text()
    before.close()
    after.close()


LARGE_DOCUMENT_TOOLS: dict[str, dict] = {
    "split-pdf": {"mode": "fixed", "every": 100},
    "remove-pages": {"pages": "1-300"},
    "rotate-pdf": {"angle": 90},
    "add-page-numbers": {"template": "{n} / {p}"},
    "add-watermark": {"type": "text", "text": "LARGE", "rotation": 45},
    "pdf-to-txt": {},
    "protect-pdf": {"password": "pw"},
    "redact-pdf": {"terms": ["Quarterly revenue"]},
    "organize-pdf": {"pages": [{"source": 0, "page": number} for number in range(600, 0, -1)]},
}


@pytest.mark.parametrize("tool", sorted(LARGE_DOCUMENT_TOOLS))
def test_large_documents_are_processed_in_reasonable_time(run, large_pdf, tool):
    started = time.perf_counter()
    result = run.run(tool, [large_pdf], LARGE_DOCUMENT_TOOLS[tool])
    elapsed = time.perf_counter() - started
    assert elapsed < 90, f"{tool} took {elapsed:.1f}s on 600 pages"
    if tool == "split-pdf":
        assert len(result.paths) == 6
    elif tool == "remove-pages":
        assert open_checked(result.path).page_count == 300
    elif tool == "organize-pdf":
        document = open_checked(result.path)
        assert "Large page 600" in document[0].get_text() and "Large page 1" in document[599].get_text()
    elif tool == "pdf-to-txt":
        assert "Large page 600" in result.path.read_text(encoding="utf-8")
    elif tool == "redact-pdf":
        assert result.stats["redactions"] == 1800
    elif tool == "protect-pdf":
        with pikepdf.open(result.path, password="pw") as pdf:
            assert len(pdf.pages) == 600


def test_option_validation_is_shared(run, text_pdf):
    assert run.fails("add-watermark", [text_pdf], {"type": "text", "text": "x", "opacity": "transparent"}).code == "INVALID_OPTIONS"
    assert run.fails("add-watermark", [text_pdf], {"type": "text", "text": "x", "color": "reddish"}).code == "INVALID_OPTIONS"
    assert run.fails("add-watermark", [text_pdf], {"type": "sticker"}).code == "INVALID_OPTIONS"
    assert run.fails("add-page-numbers", [text_pdf], {"fontSize": 5000}).code == "INVALID_OPTIONS"
    assert run.fails("add-page-numbers", [text_pdf], {"fromPage": 3, "toPage": 2}).code == "INVALID_OPTIONS"
    assert run.fails("extract-pages", [text_pdf], {"pages": "0"}).code == "INVALID_OPTIONS"
    assert run.fails("compress-pdf", [text_pdf], {"level": "ultra"}).code == "INVALID_OPTIONS"
