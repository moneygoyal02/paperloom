"""The command line protocol, plus behaviour every tool must share on difficult input."""

from __future__ import annotations

import json
import subprocess
import sys
import time

import pikepdf
import pymupdf
import pytest

from conftest import ENGINE_ROOT, HOST_ENV, open_checked

# --------------------------------------------------------------------------- protocol


def _cli(payload) -> tuple[int, list[dict], str]:
    data = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")
    process = subprocess.run([sys.executable, "-m", "pdfengine"], input=data, capture_output=True, cwd=ENGINE_ROOT, timeout=300)
    lines = [line for line in process.stdout.decode("utf-8").splitlines() if line.strip()]
    events = [json.loads(line) for line in lines]  # every stdout line must be a protocol message
    return process.returncode, events, process.stderr.decode("utf-8", "replace")


def _payload(tool, files, tmp_path, options=None, passwords=None):
    return {
        "action": "run",
        "tool": tool,
        "inputs": [{"path": str(path), "name": path.name, "kind": "pdf", "password": (passwords or {}).get(index)} for index, path in enumerate(files)],
        "options": options or {},
        "outputDir": str(tmp_path / "out"),
        "workDir": str(tmp_path / "work"),
        "env": HOST_ENV,
    }


def test_cli_reports_progress_and_result(tmp_path, text_pdf, second_pdf):
    code, events, _ = _cli(_payload("merge-pdf", [text_pdf, second_pdf], tmp_path))
    assert code == 0
    assert [event["event"] for event in events][-1] == "result"
    progress = [event["value"] for event in events if event["event"] == "progress"]
    assert progress == sorted(progress) and progress[-1] == 1.0
    result = events[-1]
    assert result["outputs"][0]["name"] == "merged.pdf" and result["outputs"][0]["mime"] == "application/pdf"
    assert result["outputs"][0]["size"] == (tmp_path / "out" / "merged.pdf").stat().st_size
    assert result["stats"] == {"pages": 5, "files": 2}


def test_cli_reports_errors_with_stable_codes(tmp_path, encrypted_pdf, text_pdf):
    code, events, _ = _cli(_payload("rotate-pdf", [encrypted_pdf], tmp_path))
    assert code == 2 and events[-1] == {
        "event": "error",
        "code": "PASSWORD_REQUIRED",
        "message": "“locked.pdf” is password protected. Enter its password to continue.",
        "detail": {"file": "locked.pdf", "index": 0},
    }
    code, events, _ = _cli(_payload("no-such-tool", [text_pdf], tmp_path))
    assert code == 2 and events[-1]["code"] == "INVALID_OPTIONS"
    code, events, _ = _cli(b"this is not json")
    assert code == 2 and events[-1]["code"] == "INVALID_OPTIONS"
    missing = _payload("rotate-pdf", [tmp_path / "gone.pdf"], tmp_path)
    code, events, _ = _cli(missing)
    assert code == 2 and events[-1]["code"] == "INTERNAL"


def test_cli_keeps_library_chatter_off_the_protocol_stream(tmp_path, text_pdf):
    """pdf2docx logs heavily; none of it may reach stdout."""
    code, events, stderr = _cli(_payload("pdf-to-word", [text_pdf], tmp_path, {"layout": "exact"}))
    assert code == 0 and events[-1]["event"] == "result"
    assert events[-1]["outputs"][0]["name"] == "report.docx"
    assert all(event["event"] in {"progress", "result"} for event in events)


def test_cli_unicode_names_and_options(tmp_path, text_pdf):
    unicode_copy = tmp_path / "Résumé – 履歴書.pdf"
    unicode_copy.write_bytes(text_pdf.read_bytes())
    payload = _payload("add-watermark", [unicode_copy], tmp_path, {"type": "text", "text": "Entwurf – 草稿"})
    code, events, _ = _cli(payload)
    assert code == 0
    assert events[-1]["outputs"][0]["name"] == "Résumé – 履歴書-watermarked.pdf"
    assert "草稿" in pymupdf.open(str(tmp_path / "out" / events[-1]["outputs"][0]["file"]))[0].get_text()


def test_cli_inspection(tmp_path, text_pdf, encrypted_pdf):
    info = _payload("", [text_pdf], tmp_path)
    info.update(action="inspect", inspect="info")
    code, events, _ = _cli(info)
    data = events[-1]["data"]
    assert code == 0 and data["pages"] == 3 and data["metadata"]["Author"] == "Dana Whitfield" and data["bookmarks"] == 3 and data["hasText"] is True
    assert data["pageSizes"][0] == [595.28, 841.89, 0]

    locked = _payload("", [encrypted_pdf], tmp_path)
    locked.update(action="inspect", inspect="info")
    code, events, _ = _cli(locked)
    assert code == 2 and events[-1]["code"] == "PASSWORD_REQUIRED"

    capabilities = {"action": "inspect", "inspect": "capabilities", "inputs": [], "outputDir": str(tmp_path / "out"), "env": HOST_ENV}
    code, events, _ = _cli(capabilities)
    data = events[-1]["data"]
    assert code == 0 and data["pymupdf"] and data["pikepdf"]
    assert data["ghostscript"] is bool(HOST_ENV["ghostscript"]) and data["libreoffice"] is bool(HOST_ENV["soffice"])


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
    "linearize-pdf": {},
    "pdf-to-jpg": {},
    "pdf-to-png": {},
    "pdf-to-word": {},
    "pdf-to-excel": {},
    "pdf-to-powerpoint": {},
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
if HOST_ENV["ghostscript"]:
    SINGLE_PDF_TOOLS["pdf-to-pdfa"] = {}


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


WORKS_ON_SCANS = [name for name in sorted(SINGLE_PDF_TOOLS) if name not in {"fill-pdf-forms", "unlock-pdf", "pdf-to-excel", "pdf-to-txt"}]


@pytest.mark.parametrize("tool", WORKS_ON_SCANS)
def test_every_pdf_tool_handles_scanned_documents(run, scanned_pdf, tool):
    result = run.run(tool, [scanned_pdf], SINGLE_PDF_TOOLS[tool])
    for path in result.paths:
        if path.suffix == ".pdf":
            password = "pw" if tool == "protect-pdf" else None
            document = open_checked(path, password)
            assert document.page_count >= 1
            document.close()


PAGE_PRESERVING = ["rotate-pdf", "add-page-numbers", "add-watermark", "compress-pdf", "optimize-pdf", "remove-metadata", "linearize-pdf", "add-text", "protect-pdf"]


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
