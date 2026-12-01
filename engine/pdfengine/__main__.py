"""Command line entry point: ``python -m pdfengine`` with a JSON job on stdin."""

from __future__ import annotations

import json
import sys
import traceback
from pathlib import Path
from typing import Any, Callable

from .core import REPAIRED_INPUTS, EngineError, InputFile, Job, emit, install_protocol_stream


def _tool_table() -> dict[str, Callable[[Job], None]]:
    from . import edit, from_pdf, optimize, organize, security, to_pdf

    return {
        # Organize
        "merge-pdf": organize.merge_pdf,
        "split-pdf": organize.split_pdf,
        "remove-pages": organize.remove_pages,
        "extract-pages": organize.extract_pages,
        "organize-pdf": organize.organize_pdf,
        "rotate-pdf": organize.rotate_pdf,
        "add-page-numbers": organize.add_page_numbers,
        "add-watermark": organize.add_watermark,
        "crop-pdf": organize.crop_pdf,
        "repair-pdf": organize.repair_pdf,
        # Optimize
        "compress-pdf": optimize.compress_pdf,
        "optimize-pdf": optimize.optimize_pdf,
        "flatten-pdf": optimize.flatten_pdf,
        "remove-metadata": optimize.remove_metadata,
        "linearize-pdf": optimize.linearize_pdf,
        # Convert to PDF
        "jpg-to-pdf": to_pdf.images_to_pdf,
        "png-to-pdf": to_pdf.images_to_pdf,
        "word-to-pdf": lambda job: to_pdf.office_to_pdf(job, "word"),
        "excel-to-pdf": lambda job: to_pdf.office_to_pdf(job, "excel"),
        "powerpoint-to-pdf": lambda job: to_pdf.office_to_pdf(job, "powerpoint"),
        "html-to-pdf": to_pdf.html_to_pdf_basic,
        "txt-to-pdf": to_pdf.txt_to_pdf,
        "epub-to-pdf": to_pdf.epub_to_pdf,
        # Convert from PDF
        "pdf-to-jpg": lambda job: from_pdf.pdf_to_images(job, "jpg"),
        "pdf-to-png": lambda job: from_pdf.pdf_to_images(job, "png"),
        "pdf-to-word": from_pdf.pdf_to_word,
        "pdf-to-excel": from_pdf.pdf_to_excel,
        "pdf-to-powerpoint": from_pdf.pdf_to_powerpoint,
        "pdf-to-pdfa": from_pdf.pdf_to_pdfa,
        "pdf-to-html": from_pdf.pdf_to_html,
        "pdf-to-txt": from_pdf.pdf_to_txt,
        # Edit
        "edit-pdf": edit.edit_elements,
        "add-text": edit.edit_elements,
        "add-images": edit.edit_elements,
        "add-shapes": edit.edit_elements,
        "add-signatures": edit.edit_elements,
        "highlight-text": edit.edit_elements,
        "draw-on-pdf": edit.edit_elements,
        "add-annotations": edit.edit_elements,
        "fill-pdf-forms": edit.fill_forms,
        # Security
        "protect-pdf": security.protect_pdf,
        "unlock-pdf": security.unlock_pdf,
        "sign-pdf": security.sign_pdf,
        "redact-pdf": security.redact_pdf,
        "compare-pdf": security.compare_pdf,
        "change-permissions": security.change_permissions,
    }


def build_job(payload: dict[str, Any]) -> Job:
    inputs: list[InputFile] = []
    main_index = 0
    for entry in payload.get("inputs") or []:
        role = str(entry.get("role") or "main")
        item = InputFile(
            path=Path(str(entry["path"])),
            name=str(entry.get("name") or Path(str(entry["path"])).name),
            kind=str(entry.get("kind") or "pdf"),
            password=entry.get("password") or None,
            role=role,
            key=entry.get("key"),
            index=main_index if role == "main" else -1,
        )
        if role == "main":
            main_index += 1
        if not item.path.is_file():
            raise EngineError("INTERNAL", "An uploaded file is no longer available. Please upload it again.")
        inputs.append(item)
    output_dir = Path(str(payload.get("outputDir") or "."))
    output_dir.mkdir(parents=True, exist_ok=True)
    work_dir = Path(str(payload["workDir"])) if payload.get("workDir") else None
    if work_dir is not None:
        work_dir.mkdir(parents=True, exist_ok=True)
    options = payload.get("options")
    return Job(
        tool=str(payload.get("tool") or ""),
        inputs=inputs,
        options=options if isinstance(options, dict) else {},
        output_dir=output_dir,
        work_dir=work_dir,
        env=payload.get("env") or {},
    )


def run(payload: dict[str, Any]) -> int:
    try:
        job = build_job(payload)
        action = str(payload.get("action") or "run")
        if action == "inspect":
            from .inspection import INSPECTORS

            inspector = INSPECTORS.get(str(payload.get("inspect") or ""))
            if inspector is None:
                raise EngineError("INVALID_OPTIONS", "Unknown inspection request.")
            emit({"event": "result", "data": inspector(job)})
            return 0
        tools = _tool_table()
        handler = tools.get(job.tool)
        if handler is None:
            raise EngineError("INVALID_OPTIONS", f"Unknown tool “{job.tool}”.")
        handler(job)
        if not job.outputs:
            raise EngineError("INTERNAL", "The tool finished without producing a file.")
        if REPAIRED_INPUTS and job.tool != "repair-pdf":
            names = ", ".join(f"“{name}”" for name in REPAIRED_INPUTS[:5])
            job.note(f"{names} had a damaged structure and was repaired automatically while being read. Check that the result is complete.")
        job.progress(1.0, "Done")
        emit({"event": "result", "outputs": job.outputs, "stats": job.stats, "notes": job.notes})
        return 0
    except EngineError as error:
        emit({"event": "error", "code": error.code, "message": error.message, "detail": error.detail})
        return 2
    except MemoryError:
        emit({"event": "error", "code": "OUT_OF_MEMORY", "message": "This file needs more memory than the server allows for one task.", "detail": {}})
        return 2
    except Exception as error:  # pragma: no cover - last line of defence
        traceback.print_exc(file=sys.stderr)
        emit(
            {
                "event": "error",
                "code": "INTERNAL",
                "message": "Something went wrong while processing this file. It may be damaged or use an unsupported feature.",
                "detail": {"type": type(error).__name__, "reason": str(error)[:300]},
            }
        )
        return 3


def main() -> None:
    install_protocol_stream()
    try:
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("job must be an object")
    except Exception:
        emit({"event": "error", "code": "INVALID_OPTIONS", "message": "The job description is not valid JSON.", "detail": {}})
        sys.exit(2)
    sys.exit(run(payload))


if __name__ == "__main__":
    main()
