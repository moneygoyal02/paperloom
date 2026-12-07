"""Convert from PDF: images, PowerPoint, HTML, text.

PDF to Word, PDF to Excel and PDF to PDF/A left the application with step 4b of the local-processing
plan (docs/17-phase-4-plan.md, section 6.5).
"""

from __future__ import annotations

import html
import io
import re
from pathlib import Path

import pymupdf
from PIL import Image

from .core import (
    EngineError,
    InputFile,
    Job,
    derotate_document,
    make_upright,
    open_pdf,
    opt_bool,
    opt_int,
    opt_str,
    parse_pages,
    reading_flags,
)

MAX_OUTPUT_FILES = 2000
MAX_RENDER_SIDE_PX = 12000
DPI_PRESETS = {"screen": 96, "normal": 150, "high": 300}


# --------------------------------------------------------------------------- OCR support


def tessdata_directory(job: Job) -> str | None:
    value = (job.env or {}).get("tessdata")
    if value and Path(str(value)).is_dir() and any(Path(str(value)).glob("*.traineddata")):
        return str(value)
    return None


def ocr_languages(job: Job) -> str:
    requested = opt_str(job.options, "ocrLanguage", "eng", max_length=60)
    directory = tessdata_directory(job)
    available = {path.stem for path in Path(directory).glob("*.traineddata")} if directory else set()
    chosen = [code for code in re.split(r"[+,\s]+", requested) if code in available]
    return "+".join(chosen) if chosen else ("eng" if "eng" in available else next(iter(available), "eng"))


def page_has_text(page: pymupdf.Page) -> bool:
    return bool(page.get_text("text").strip())


def ocr_textpage(job: Job, page: pymupdf.Page) -> pymupdf.TextPage:
    directory = tessdata_directory(job)
    if not directory:
        raise EngineError(
            "TOOL_UNAVAILABLE",
            "OCR is not available on this server because the Tesseract language data is not installed.",
            requires="tessdata",
        )
    try:
        return page.get_textpage_ocr(language=ocr_languages(job), dpi=300, full=True, tessdata=directory)
    except Exception as error:
        raise EngineError("CONVERSION_FAILED", f"Text recognition failed on page {page.number + 1}: {str(error)[:160]}") from None


def text_source(job: Job, page: pymupdf.Page, use_ocr: bool) -> pymupdf.TextPage | None:
    """The OCR text layer for a page without selectable text, or None to use the page's own text."""
    if use_ocr and not page_has_text(page):
        return ocr_textpage(job, page)
    return None


def _require_ocr_available(job: Job, use_ocr: bool) -> None:
    if use_ocr and not tessdata_directory(job):
        raise EngineError(
            "TOOL_UNAVAILABLE",
            "OCR is not available on this server because the Tesseract language data is not installed. Turn off OCR to convert the selectable text only.",
            requires="tessdata",
        )


# --------------------------------------------------------------------------- images


def _pixmap_to_image(pixmap: pymupdf.Pixmap) -> Image.Image:
    if pixmap.colorspace is None:
        return Image.frombytes("L", (pixmap.width, pixmap.height), pixmap.samples)
    if pixmap.colorspace.n not in (1, 3):
        pixmap = pymupdf.Pixmap(pymupdf.csRGB, pixmap)
    mode = {(1, False): "L", (1, True): "LA", (3, False): "RGB", (3, True): "RGBA"}[(pixmap.colorspace.n, bool(pixmap.alpha))]
    return Image.frombytes(mode, (pixmap.width, pixmap.height), pixmap.samples)


def _save_image(image: Image.Image, path: Path, image_format: str, quality: int) -> None:
    if image_format == "jpg":
        if image.mode in {"RGBA", "LA"}:
            background = Image.new("RGB", image.size, (255, 255, 255))
            background.paste(image.convert("RGBA"), mask=image.convert("RGBA").getchannel("A"))
            image = background
        elif image.mode not in {"RGB", "L"}:
            image = image.convert("RGB")
        image.save(path, format="JPEG", quality=quality, optimize=True)
    else:
        image.save(path, format="PNG", optimize=True)


def _extract_embedded(job: Job, document: pymupdf.Document, source: InputFile, image_format: str, quality: int, minimum_side: int) -> int:
    seen: set[int] = set()
    saved = 0
    for page_index in range(document.page_count):
        for entry in document.get_page_images(page_index, full=True):
            xref, mask_xref = entry[0], entry[1]
            if xref in seen:
                continue
            seen.add(xref)
            try:
                pixmap = pymupdf.Pixmap(document, xref)
                if mask_xref > 0:
                    try:
                        mask = pymupdf.Pixmap(document, mask_xref)
                        if pixmap.alpha:
                            pixmap = pymupdf.Pixmap(pixmap, 0)
                        if pixmap.colorspace is not None and pixmap.colorspace.n not in (1, 3):
                            pixmap = pymupdf.Pixmap(pymupdf.csRGB, pixmap)
                        pixmap = pymupdf.Pixmap(pixmap, mask)
                    except Exception:
                        pass
                if pixmap.width < minimum_side or pixmap.height < minimum_side:
                    continue
                image = _pixmap_to_image(pixmap)
            except Exception:
                continue
            saved += 1
            if saved > MAX_OUTPUT_FILES:
                raise EngineError("LIMIT_EXCEEDED", f"This PDF contains more than {MAX_OUTPUT_FILES} images. Split it first.")
            output = job.out_path(f"{source.stem}-image-{saved:03d}.{image_format}")
            _save_image(image, output, image_format, quality)
            job.add_output(output, width=image.width, height=image.height, page=page_index + 1)
        job.progress(0.95 * (page_index + 1) / document.page_count, f"Scanning page {page_index + 1} of {document.page_count}")
    return saved


def pdf_to_images(job: Job, image_format: str) -> None:
    options = job.options
    mode = opt_str(options, "mode", "pages", ["pages", "extract"])
    dpi = DPI_PRESETS[opt_str(options, "quality", "normal", list(DPI_PRESETS))]
    if options.get("dpi"):
        dpi = opt_int(options, "dpi", dpi, 36, 600)
    jpeg_quality = opt_int(options, "jpegQuality", 88, 20, 100)
    grayscale = opt_bool(options, "grayscale", False)
    transparent = image_format == "png" and opt_bool(options, "transparent", False)
    minimum_side = opt_int(options, "minimumSize", 32, 1, 5000)
    sources = job.main_inputs()
    total_images = 0

    for position, source in enumerate(sources):
        document = open_pdf(source)
        if mode == "extract":
            total_images += _extract_embedded(job, document, source, image_format, jpeg_quality, minimum_side)
            document.close()
            continue
        targets = parse_pages(options.get("pages") or "all", document.page_count)
        if len(job.outputs) + len(targets) > MAX_OUTPUT_FILES:
            raise EngineError("LIMIT_EXCEEDED", f"This would create more than {MAX_OUTPUT_FILES} images. Choose a page range.")
        digits = max(2, len(str(document.page_count)))
        for sequence, page_index in enumerate(targets):
            page = document[page_index]
            zoom = dpi / 72.0
            longest = max(page.rect.width, page.rect.height) * zoom
            if longest > MAX_RENDER_SIDE_PX:
                zoom *= MAX_RENDER_SIDE_PX / longest
            pixmap = page.get_pixmap(
                matrix=pymupdf.Matrix(zoom, zoom),
                colorspace=pymupdf.csGRAY if grayscale else pymupdf.csRGB,
                alpha=transparent,
            )
            output = job.out_path(f"{source.stem}-page-{page_index + 1:0{digits}d}.{image_format}")
            if image_format == "jpg":
                pixmap.save(str(output), output="jpeg", jpg_quality=jpeg_quality)
            else:
                pixmap.save(str(output), output="png")
            job.add_output(output, width=pixmap.width, height=pixmap.height, page=page_index + 1)
            total_images += 1
            job.progress(
                (position + 0.98 * (sequence + 1) / len(targets)) / len(sources),
                f"Rendered page {sequence + 1} of {len(targets)}",
            )
        document.close()

    if total_images == 0:
        raise EngineError("NOTHING_TO_DO", "No embedded images were found in " + ("this PDF." if len(sources) == 1 else "these PDFs.") + " Use “Page to image” to render whole pages instead.")
    job.stats.update(images=total_images, mode=mode, dpi=dpi if mode == "pages" else None)


# --------------------------------------------------------------------------- PowerPoint


def pdf_to_powerpoint(job: Job) -> None:
    """One slide for every page, each a picture of its page.

    That is what the tool makes since step 4b of the local-processing plan
    (docs/17-phase-4-plan.md, section 6.2): on the visitor's device the pages are drawn by the
    local engine and put into a presentation by the worker (src/engine/slides.ts). The server of
    a development build does the same with other programs until it leaves in phase 5; slides
    whose text can be edited are no longer made by either.
    """
    from pptx import Presentation
    from pptx.util import Emu

    sources = job.main_inputs()
    slides = 0

    for position, source in enumerate(sources):
        document = open_pdf(source)
        page_count = document.page_count
        if page_count > 1000:
            raise EngineError("LIMIT_EXCEEDED", "PDF to PowerPoint supports up to 1,000 pages per file.")
        first = document[0].rect
        # PowerPoint accepts slides between 1 and 56 inches per side.
        base = min(1.0, 4032.0 / max(first.width, first.height))
        base = max(base, 72.0 / min(first.width, first.height))
        slide_width = first.width * base
        slide_height = first.height * base
        presentation = Presentation()
        presentation.slide_width = Emu(int(slide_width * 12700))
        presentation.slide_height = Emu(int(slide_height * 12700))
        blank_layout = presentation.slide_layouts[6]

        for page_index in range(page_count):
            single = pymupdf.open()
            single.insert_pdf(document, from_page=page_index, to_page=page_index)
            page = single[0]
            make_upright(page)
            scale = min(slide_width / page.rect.width, slide_height / page.rect.height)
            offset_x = (slide_width - page.rect.width * scale) / 2
            offset_y = (slide_height - page.rect.height * scale) / 2
            slide = presentation.slides.add_slide(blank_layout)

            has_photos = bool(page.get_images())
            pixmap = page.get_pixmap(dpi=200, alpha=False)
            picture = pixmap.tobytes("jpeg", jpg_quality=88) if has_photos else pixmap.tobytes("png")
            slide.shapes.add_picture(
                io.BytesIO(picture),
                Emu(int(offset_x * 12700)),
                Emu(int(offset_y * 12700)),
                Emu(int(page.rect.width * scale * 12700)),
                Emu(int(page.rect.height * scale * 12700)),
            )
            single.close()
            job.progress(
                (position + 0.95 * (page_index + 1) / page_count) / len(sources),
                f"Building slide {page_index + 1} of {page_count}",
            )

        output = job.out_path(f"{source.stem}.pptx")
        presentation.save(str(output))
        job.add_output(output, pages=page_count, slides=page_count)
        slides += page_count
        document.close()
    job.stats.update(files=len(sources), slides=slides)


# --------------------------------------------------------------------------- HTML

HTML_LAYOUT_CSS = """
body { margin: 0; padding: 24px 0; background: #e9ebf2; font-family: sans-serif; }
.page { position: relative; margin: 0 auto 24px; background: #fff; box-shadow: 0 1px 6px rgba(20, 20, 40, .25); overflow: hidden; }
.page p { position: absolute; margin: 0; white-space: pre; }
.page img { position: absolute; }
"""
HTML_FLOW_CSS = """
body { margin: 0; background: #f4f5f9; font-family: Georgia, 'Times New Roman', serif; color: #1b1b22; }
main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.5rem; background: #fff; line-height: 1.55; }
section { padding-bottom: 1.5rem; margin-bottom: 1.5rem; border-bottom: 1px solid #e3e5ee; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; } td, th { border: 1px solid #c9ccd8; padding: 4px 8px; }
"""


def pdf_to_html(job: Job) -> None:
    options = job.options
    layout = opt_str(options, "mode", "layout", ["layout", "flow"]) == "layout"
    include_images = opt_bool(options, "images", True)
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        document = open_pdf(source)
        derotate_document(document)
        title = (document.metadata or {}).get("title") or source.stem
        flags = reading_flags(pymupdf.TEXTFLAGS_HTML if layout else pymupdf.TEXTFLAGS_XHTML)
        if not include_images:
            flags &= ~pymupdf.TEXT_PRESERVE_IMAGES
        sections: list[str] = []
        for page_index in range(document.page_count):
            page = document[page_index]
            fragment = page.get_text("html" if layout else "xhtml", flags=flags)
            if layout:
                fragment = re.sub(r'^\s*<div id="page0"', f'<div id="page-{page_index + 1}" class="page"', fragment, count=1)
                sections.append(fragment)
            else:
                fragment = re.sub(r'^\s*<div id="page0">', "", fragment, count=1)
                fragment = re.sub(r"</div>\s*$", "", fragment, count=1)
                sections.append(f'<section id="page-{page_index + 1}">{fragment}</section>')
            job.progress(
                (position + 0.92 * (page_index + 1) / document.page_count) / len(sources),
                f"Converting page {page_index + 1} of {document.page_count}",
            )
        body = "".join(sections) if layout else f"<main>{''.join(sections)}</main>"
        markup = (
            "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
            f"<title>{html.escape(str(title))}</title>\n<style>{HTML_LAYOUT_CSS if layout else HTML_FLOW_CSS}</style>\n</head>\n<body>\n{body}\n</body>\n</html>\n"
        )
        output = job.out_path(f"{source.stem}.html")
        output.write_text(markup, encoding="utf-8")
        job.add_output(output, pages=document.page_count)
        document.close()
    job.stats.update(files=len(sources))


# --------------------------------------------------------------------------- text


def pdf_to_txt(job: Job) -> None:
    options = job.options
    reading_order = opt_str(options, "order", "reading", ["reading", "raw"]) == "reading"
    separator = opt_str(options, "pageBreaks", "marker", ["none", "marker", "formfeed"])
    use_ocr = opt_bool(options, "ocr", False)
    _require_ocr_available(job, use_ocr)
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        document = open_pdf(source)
        derotate_document(document)
        targets = parse_pages(options.get("pages") or "all", document.page_count)
        chunks: list[str] = []
        characters = 0
        recognised = 0
        for sequence, page_index in enumerate(targets):
            page = document[page_index]
            text_page = text_source(job, page, use_ocr)
            if text_page is not None:
                recognised += 1
                text = page.get_text("text", sort=reading_order, textpage=text_page)
            else:
                text = page.get_text("text", sort=reading_order, flags=reading_flags(pymupdf.TEXTFLAGS_TEXT))
            text = text.strip("\n")
            characters += len(text.strip())
            if separator == "marker":
                chunks.append(f"--- Page {page_index + 1} ---\n{text}\n")
            elif separator == "formfeed":
                chunks.append(text + "\n\f")
            else:
                chunks.append(text + "\n")
            job.progress(
                (position + 0.95 * (sequence + 1) / len(targets)) / len(sources),
                f"Reading page {sequence + 1} of {len(targets)}",
            )
        if characters == 0:
            document.close()
            hint = " Turn on OCR to read scanned pages." if tessdata_directory(job) and not use_ocr else ""
            raise EngineError("NO_TEXT", f"“{source.name}” has no selectable text - it looks like a scanned document.{hint}", file=source.name)
        output = job.out_path(f"{source.stem}.txt")
        output.write_text("\n".join(chunks) if separator != "formfeed" else "".join(chunks), encoding="utf-8")
        job.add_output(output, pages=len(targets), characters=characters, ocrPages=recognised)
        job.stats.update(characters=characters, ocrPages=recognised)
        document.close()
    job.stats.update(files=len(sources))
