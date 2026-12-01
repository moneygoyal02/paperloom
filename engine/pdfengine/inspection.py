"""Read-only questions the web app asks about an uploaded file before a job is created."""

from __future__ import annotations

import importlib.metadata
from pathlib import Path
from typing import Any

import pymupdf

from .core import EngineError, Job, find_program, open_pdf
from .edit import has_xfa, list_form_fields
from .from_pdf import tessdata_directory
from .optimize import read_metadata
from .security import PATTERNS, find_matches

MAX_SEARCH_RESULTS = 3000


def document_info(job: Job) -> dict[str, Any]:
    source = job.single_input()
    document = open_pdf(source)
    sizes = [[round(page.rect.width, 2), round(page.rect.height, 2), page.rotation] for page in document.pages(0, min(document.page_count, 300))]
    sample = range(min(document.page_count, 5))
    annotations = 0
    widgets = 0
    for page in document.pages(0, min(document.page_count, 200)):
        annotations += sum(1 for _ in page.annots())
        widgets += sum(1 for _ in page.widgets())
    info = {
        "pages": document.page_count,
        "pageSizes": sizes,
        "encrypted": bool(document.needs_pass or document.is_encrypted or (document.metadata or {}).get("encryption")),
        "metadata": read_metadata(document),
        "hasXmp": bool((document.get_xml_metadata() or "").strip()),
        "hasText": any(document[index].get_text("text").strip() for index in sample),
        "formFields": widgets,
        "annotations": annotations,
        "attachments": document.embfile_count(),
        "bookmarks": len(document.get_toc(simple=True)),
        "repaired": bool(document.is_repaired),
    }
    document.close()
    return info


def form_fields(job: Job) -> dict[str, Any]:
    source = job.single_input()
    document = open_pdf(source)
    fields = list_form_fields(document)
    result = {"fields": fields, "xfa": has_xfa(document) if not fields else False, "pages": document.page_count}
    document.close()
    return result


def search(job: Job) -> dict[str, Any]:
    source = job.single_input()
    document = open_pdf(source)
    terms = [str(term) for term in (job.options.get("terms") or []) if str(term).strip()][:100]
    patterns = [str(name) for name in (job.options.get("patterns") or []) if str(name) in PATTERNS]
    if not terms and not patterns:
        raise EngineError("INVALID_OPTIONS", "Type some text to search for, or choose a pattern.")
    matches: list[dict[str, Any]] = []
    truncated = False
    has_text = False
    for page in document:
        width, height = page.rect.width, page.rect.height
        if not has_text and page.get_text("text").strip():
            has_text = True
        for match in find_matches(page, terms, patterns):
            rect = match["rect"] * page.rotation_matrix  # text coordinates ignore page rotation
            rect.normalize()
            matches.append(
                {
                    "page": page.number + 1,
                    "rect": [rect.x0 / width, rect.y0 / height, rect.width / width, rect.height / height],
                    "text": match["text"][:120],
                    "kind": match["kind"],
                }
            )
            if len(matches) >= MAX_SEARCH_RESULTS:
                truncated = True
                break
        if truncated:
            break
    document.close()
    return {"matches": matches, "truncated": truncated, "hasText": has_text}


def capabilities(job: Job) -> dict[str, Any]:
    def version(package: str) -> str | None:
        try:
            return importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            return None

    tessdata = tessdata_directory(job)
    return {
        "engine": "pdfengine",
        "pymupdf": pymupdf.__version__,
        "mupdf": pymupdf.mupdf_version,
        "pikepdf": version("pikepdf"),
        "pdf2docx": version("pdf2docx"),
        "pyhanko": version("pyHanko"),
        "libreoffice": bool(find_program(job, "soffice")),
        "ghostscript": bool(find_program(job, "ghostscript")),
        "chromium": bool(find_program(job, "chrome")),
        "ocrLanguages": sorted(path.stem for path in Path(tessdata).glob("*.traineddata")) if tessdata else [],
    }


INSPECTORS = {
    "info": document_info,
    "form-fields": form_fields,
    "search": search,
    "capabilities": capabilities,
}
