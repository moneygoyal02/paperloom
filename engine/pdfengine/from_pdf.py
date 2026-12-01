"""Convert from PDF: images, Word, Excel, PowerPoint, PDF/A, HTML, text."""

from __future__ import annotations

import html
import io
import re
from collections import Counter
from pathlib import Path
from typing import Any

import pikepdf
import pymupdf
from PIL import Image

from .core import (
    EngineError,
    InputFile,
    Job,
    derotate_document,
    expand_ligatures,
    find_program,
    make_upright,
    open_pdf,
    opt_bool,
    opt_int,
    opt_str,
    parse_pages,
    plural,
    reading_flags,
    run_program,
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


# --------------------------------------------------------------------------- Word


def _span_style(span: dict[str, Any]) -> tuple[bool, bool, bool, bool]:
    flags = int(span.get("flags", 0))
    name = str(span.get("font", "")).lower()
    bold = bool(flags & 16) or "bold" in name or "black" in name
    italic = bool(flags & 2) or "italic" in name or "oblique" in name
    serif = bool(flags & 4)
    mono = bool(flags & 8)
    return bold, italic, serif, mono


def _font_name(serif: bool, mono: bool) -> str:
    if mono:
        return "Courier New"
    return "Times New Roman" if serif else "Arial"


def _int_to_rgb(color: int) -> tuple[int, int, int]:
    return (color >> 16) & 255, (color >> 8) & 255, color & 255


def _body_font_size(document: pymupdf.Document) -> float:
    weights: Counter[float] = Counter()
    for page_index in range(min(document.page_count, 15)):
        for block in document[page_index].get_text("dict").get("blocks", []):
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    weights[round(float(span.get("size", 11)) * 2) / 2] += len(span.get("text", ""))
    return weights.most_common(1)[0][0] if weights else 11.0


def _inside(inner: tuple[float, float, float, float], outer: Any) -> bool:
    center_x = (inner[0] + inner[2]) / 2
    center_y = (inner[1] + inner[3]) / 2
    return outer[0] - 1 <= center_x <= outer[2] + 1 and outer[1] - 1 <= center_y <= outer[3] + 1


def _find_tables(page: pymupdf.Page) -> list[tuple[tuple[float, float, float, float], list[list[str]]]]:
    found: list[tuple[tuple[float, float, float, float], list[list[str]]]] = []
    try:
        finder = page.find_tables()
    except Exception:
        return found
    for table in finder.tables:
        try:
            rows = [["" if cell is None else expand_ligatures(str(cell)).strip() for cell in row] for row in table.extract()]
        except Exception:
            continue
        if len(rows) >= 2 and max(len(row) for row in rows) >= 2 and any(any(row) for row in rows):
            found.append((tuple(table.bbox), rows))
    return found


def _flow_docx(job: Job, document: pymupdf.Document, output: Path, use_ocr: bool) -> None:
    """Rebuild the document as flowing, easily editable paragraphs, tables and pictures."""
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Emu, Pt, RGBColor

    word = Document()
    first = document[0].rect
    section = word.sections[0]
    section.page_width = Emu(int(first.width * 12700))
    section.page_height = Emu(int(first.height * 12700))
    margin = min(72.0, first.width * 0.12)
    for side in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
        setattr(section, side, Emu(int(margin * 12700)))
    body_width = first.width - 2 * margin
    body_size = _body_font_size(document)
    word.styles["Normal"].font.size = Pt(body_size)
    word.styles["Normal"].font.name = "Arial"

    total = document.page_count
    for page_index in range(total):
        page = document[page_index]
        if page_index:
            word.add_page_break()
        text_page = text_source(job, page, use_ocr)
        tables = [] if text_page is not None else _find_tables(page)
        content = page.get_text("dict", sort=True, textpage=text_page) if text_page is not None else page.get_text("dict", sort=True, flags=reading_flags(pymupdf.TEXTFLAGS_DICT))
        items: list[tuple[float, float, str, Any]] = [(bbox[1], bbox[0], "table", rows) for bbox, rows in tables]
        for block in content.get("blocks", []):
            bbox = tuple(block.get("bbox", (0, 0, 0, 0)))
            if any(_inside(bbox, table_bbox) for table_bbox, _ in tables):
                continue
            items.append((bbox[1], bbox[0], "image" if block.get("type") == 1 else "text", block))

        for _, _, kind, payload in sorted(items, key=lambda item: (round(item[0] / 4), item[1])):
            if kind == "table":
                column_count = max(len(row) for row in payload)
                table = word.add_table(rows=len(payload), cols=column_count)
                table.style = "Table Grid"
                for row_index, row in enumerate(payload):
                    for column_index, value in enumerate(row):
                        table.cell(row_index, column_index).text = value
                word.add_paragraph()
            elif kind == "image":
                try:
                    data = payload.get("image")
                    extension = str(payload.get("ext", "")).lower()
                    if extension not in {"png", "jpeg", "jpg", "gif", "bmp", "tiff"}:
                        data = pymupdf.Pixmap(data).tobytes("png")
                    width = min(body_width, max(8.0, payload["bbox"][2] - payload["bbox"][0]))
                    word.add_picture(io.BytesIO(data), width=Emu(int(width * 12700)))
                except Exception:
                    continue
            else:
                lines = [line for line in payload.get("lines", []) if any(span.get("text", "").strip() for span in line.get("spans", []))]
                if not lines:
                    continue
                largest = max(float(span.get("size", body_size)) for line in lines for span in line["spans"])
                plain = " ".join("".join(span.get("text", "") for span in line["spans"]).strip() for line in lines)
                paragraph = word.add_paragraph()
                if largest >= body_size * 1.7 and len(plain) < 140:
                    paragraph.style = word.styles["Heading 1"]
                elif largest >= body_size * 1.3 and len(plain) < 140:
                    paragraph.style = word.styles["Heading 2"]
                bbox = payload["bbox"]
                left_gap = bbox[0]
                right_gap = page.rect.width - bbox[2]
                if abs(left_gap - right_gap) < page.rect.width * 0.04 and left_gap > page.rect.width * 0.18:
                    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                for line_index, line in enumerate(lines):
                    spans = [span for span in line["spans"] if span.get("text")]
                    for span_index, span in enumerate(spans):
                        text = span["text"]
                        is_last_span = span_index == len(spans) - 1
                        if is_last_span and line_index < len(lines) - 1:
                            if text.endswith("-") and len(text) > 1 and text[-2].isalpha():
                                text = text[:-1]
                            elif not text.endswith(" "):
                                text += " "
                        if not text:
                            continue
                        run = paragraph.add_run(text)
                        bold, italic, serif, mono = _span_style(span)
                        run.bold = bold or None
                        run.italic = italic or None
                        run.font.size = Pt(max(4.0, float(span.get("size", body_size))))
                        run.font.name = _font_name(serif, mono)
                        red, green, blue = _int_to_rgb(int(span.get("color", 0)))
                        if (red, green, blue) != (0, 0, 0):
                            run.font.color.rgb = RGBColor(red, green, blue)
        job.progress(0.1 + 0.85 * (page_index + 1) / total, f"Converting page {page_index + 1} of {total}")
    word.save(str(output))


def pdf_to_word(job: Job) -> None:
    options = job.options
    layout = opt_str(options, "layout", "exact", ["exact", "flow"])
    use_ocr = opt_bool(options, "ocr", False)
    _require_ocr_available(job, use_ocr)
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        document = open_pdf(source)
        page_count = document.page_count
        rotated = any(page.rotation for page in document)
        derotate_document(document)
        textless = sum(1 for index in range(page_count) if not page_has_text(document[index]))
        output = job.out_path(f"{source.stem}.docx")
        method = layout
        if textless and not use_ocr:
            job.note(
                f"{plural(textless, 'page')} in “{source.name}” "
                + ("has" if textless == 1 else "have")
                + " no selectable text (scanned). Those pages are inserted as pictures"
                + (". Turn on OCR to make them editable." if tessdata_directory(job) else ".")
            )
        if layout == "exact" and not (use_ocr and textless):
            job.progress((position + 0.15) / len(sources), f"Analysing the layout of {source.name}")
            try:
                from pdf2docx import Converter

                if rotated or source.password:
                    # pdf2docx reads the file itself: give it an upright, unlocked working copy.
                    working = job.scratch("word") / "upright.pdf"
                    document.save(str(working), encryption=pymupdf.PDF_ENCRYPT_NONE)
                    converter = Converter(str(working))
                else:
                    converter = Converter(str(source.path))
                try:
                    converter.convert(str(output), start=0, end=None, multi_processing=False)
                finally:
                    converter.close()
                if not output.exists() or output.stat().st_size == 0:
                    raise RuntimeError("empty result")
            except Exception:
                output.unlink(missing_ok=True)
                method = "flow"
                job.note("The exact-layout converter could not process this document, so the text-flow converter was used.")
                _flow_docx(job, document, output, use_ocr)
        else:
            method = "flow"
            _flow_docx(job, document, output, use_ocr)
        document.close()
        job.add_output(output, pages=page_count, method=method)
        job.progress(0.98 * (position + 1) / len(sources), f"Converted {position + 1} of {len(sources)} files")
    job.stats.update(files=len(sources), ocr=use_ocr)


# --------------------------------------------------------------------------- Excel

_NUMBER = re.compile(r"^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$")
_PERCENT = re.compile(r"^[-+]?\d+(\.\d+)?%$")


def _coerce_cell(text: str) -> tuple[Any, str | None]:
    value = text.strip()
    if not value:
        return None, None
    if _NUMBER.match(value):
        digits = value.lstrip("+-").replace(",", "")
        if (digits.startswith("0") and len(digits) > 1 and not digits.startswith("0.")) or len(digits.split(".")[0]) > 15:
            return value, None  # identifiers such as 00123 or very long numbers stay text
        number = float(value.replace(",", ""))
        if "." not in value:
            return int(number), "#,##0" if "," in value else None
        decimals = len(value.split(".")[1])
        return number, ("#,##0." if "," in value else "0.") + "0" * decimals
    if _PERCENT.match(value):
        decimals = len(value.rstrip("%").split(".")[1]) if "." in value else 0
        return float(value.rstrip("%")) / 100.0, "0" + ("." + "0" * decimals if decimals else "") + "%"
    return value, None


def _rows_from_words(words: list[tuple], excluded: list[tuple[float, float, float, float]]) -> list[tuple[float, list[str]]]:
    """Rebuild rows and columns from word positions for pages without ruled tables."""
    kept = [word for word in words if not any(_inside(word[:4], bbox) for bbox in excluded)]
    if not kept:
        return []
    kept.sort(key=lambda word: ((word[1] + word[3]) / 2, word[0]))
    lines: list[list[tuple]] = []
    for word in kept:
        center = (word[1] + word[3]) / 2
        height = word[3] - word[1]
        if lines:
            last = lines[-1][-1]
            last_center = (last[1] + last[3]) / 2
            if abs(center - last_center) <= max(2.0, 0.5 * min(height, last[3] - last[1])):
                lines[-1].append(word)
                continue
        lines.append([word])

    segmented: list[tuple[float, list[tuple[float, str]]]] = []
    for line in lines:
        line.sort(key=lambda word: word[0])
        cells: list[tuple[float, str]] = []
        start = line[0][0]
        parts = [line[0][4]]
        for previous, current in zip(line, line[1:]):
            gap = current[0] - previous[2]
            threshold = max(9.0, 0.9 * (previous[3] - previous[1]))
            if gap > threshold:
                cells.append((start, " ".join(parts)))
                start, parts = current[0], [current[4]]
            else:
                parts.append(current[4])
        cells.append((start, " ".join(parts)))
        segmented.append((line[0][1], cells))

    # Cluster cell start positions into columns so values line up vertically.
    starts = sorted(start for _, cells in segmented if len(cells) > 1 for start, _ in cells)
    columns: list[float] = []
    for start in starts:
        if not columns or start - columns[-1] > 12.0:
            columns.append(start)
    rows: list[tuple[float, list[str]]] = []
    for top, cells in segmented:
        if len(cells) == 1 or not columns:
            rows.append((top, [cells[0][1]] if len(cells) == 1 else [text for _, text in cells]))
            continue
        row = [""] * len(columns)
        for start, text in cells:
            index = min(range(len(columns)), key=lambda column: abs(columns[column] - start))
            row[index] = f"{row[index]} {text}".strip()
        rows.append((top, row))
    return rows


def pdf_to_excel(job: Job) -> None:
    import openpyxl
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    options = job.options
    single_sheet = opt_str(options, "layout", "multiple", ["single", "multiple"]) == "single"
    use_ocr = opt_bool(options, "ocr", False)
    _require_ocr_available(job, use_ocr)
    sources = job.main_inputs()
    bold = Font(bold=True)

    for position, source in enumerate(sources):
        document = open_pdf(source)
        derotate_document(document)
        workbook = openpyxl.Workbook()
        workbook.remove(workbook.active)
        shared = workbook.create_sheet("Sheet1") if single_sheet else None
        table_count = 0
        cell_count = 0
        widths: dict[tuple[str, int], int] = {}

        for page_index in range(document.page_count):
            page = document[page_index]
            text_page = text_source(job, page, use_ocr)
            tables = [] if text_page is not None else _find_tables(page)
            words = page.get_text("words", textpage=text_page) if text_page is not None else page.get_text("words", flags=reading_flags(pymupdf.TEXTFLAGS_WORDS))
            blocks: list[tuple[float, list[list[str]], bool]] = [(bbox[1], rows, True) for bbox, rows in tables]
            blocks.extend((top, [row], False) for top, row in _rows_from_words(words, [bbox for bbox, _ in tables]))
            if not blocks:
                continue
            sheet = shared if shared is not None else workbook.create_sheet(f"Page {page_index + 1}")
            row_number = sheet.max_row + 2 if (shared is not None and sheet.max_row > 1) else (sheet.max_row + 1 if sheet.max_row > 1 or sheet["A1"].value is not None else 1)
            previous_was_table = False
            for _, rows, is_table in sorted(blocks, key=lambda block: block[0]):
                if is_table:
                    table_count += 1
                    if row_number > 1 and not previous_was_table:
                        row_number += 0
                for row_offset, row in enumerate(rows):
                    for column_index, text in enumerate(row, start=1):
                        value, number_format = _coerce_cell(text)
                        if value is None:
                            continue
                        cell = sheet.cell(row=row_number, column=column_index, value=value)
                        if number_format:
                            cell.number_format = number_format
                        if is_table and row_offset == 0:
                            cell.font = bold
                        cell_count += 1
                        key = (sheet.title, column_index)
                        widths[key] = max(widths.get(key, 0), min(60, len(str(text))))
                    row_number += 1
                previous_was_table = is_table
            job.progress(
                (position + 0.9 * (page_index + 1) / document.page_count) / len(sources),
                f"Extracting page {page_index + 1} of {document.page_count}",
            )

        if cell_count == 0:
            document.close()
            hint = " Turn on OCR to read scanned pages." if tessdata_directory(job) and not use_ocr else ""
            raise EngineError("NO_TEXT", f"“{source.name}” has no selectable text or tables to extract (it looks like a scan).{hint}", file=source.name)
        for (sheet_title, column_index), width in widths.items():
            workbook[sheet_title].column_dimensions[get_column_letter(column_index)].width = max(8, width + 2)
        if not workbook.sheetnames:
            workbook.create_sheet("Sheet1")
        output = job.out_path(f"{source.stem}.xlsx")
        workbook.save(str(output))
        job.add_output(output, pages=document.page_count, tables=table_count, cells=cell_count)
        job.stats.update(tables=table_count, cells=cell_count)
        document.close()
    job.stats.update(files=len(sources), ocr=use_ocr)


# --------------------------------------------------------------------------- PowerPoint


def pdf_to_powerpoint(job: Job) -> None:
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.enum.text import MSO_AUTO_SIZE
    from pptx.util import Emu, Pt

    options = job.options
    editable = opt_str(options, "mode", "editable", ["editable", "image"]) == "editable"
    sources = job.main_inputs()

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
        text_boxes = 0

        for page_index in range(page_count):
            single = pymupdf.open()
            single.insert_pdf(document, from_page=page_index, to_page=page_index)
            page = single[0]
            make_upright(page)
            scale = min(slide_width / page.rect.width, slide_height / page.rect.height)
            offset_x = (slide_width - page.rect.width * scale) / 2
            offset_y = (slide_height - page.rect.height * scale) / 2
            slide = presentation.slides.add_slide(blank_layout)

            blocks: list[dict[str, Any]] = []
            if editable:
                flags = reading_flags(pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
                for block in page.get_text("dict", flags=flags).get("blocks", []):
                    lines = [
                        line
                        for line in block.get("lines", [])
                        if abs(line.get("dir", (1, 0))[0] - 1.0) < 0.01 and any(span.get("text", "").strip() for span in line.get("spans", []))
                    ]
                    if lines:
                        blocks.append({"lines": lines})
                for block in blocks:
                    for line in block["lines"]:
                        page.add_redact_annot(pymupdf.Rect(line["bbox"]), fill=False, cross_out=False)
                if blocks:
                    page.apply_redactions(
                        images=pymupdf.PDF_REDACT_IMAGE_NONE,
                        graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                        text=pymupdf.PDF_REDACT_TEXT_REMOVE,
                    )

            has_photos = bool(page.get_images())
            pixmap = page.get_pixmap(dpi=150 if editable else 200, alpha=False)
            picture = pixmap.tobytes("jpeg", jpg_quality=88) if has_photos else pixmap.tobytes("png")
            slide.shapes.add_picture(
                io.BytesIO(picture),
                Emu(int(offset_x * 12700)),
                Emu(int(offset_y * 12700)),
                Emu(int(page.rect.width * scale * 12700)),
                Emu(int(page.rect.height * scale * 12700)),
            )

            for block in blocks:
                lines = block["lines"]
                left = min(line["bbox"][0] for line in lines)
                top = min(line["bbox"][1] for line in lines)
                right = max(line["bbox"][2] for line in lines)
                bottom = max(line["bbox"][3] for line in lines)
                box = slide.shapes.add_textbox(
                    Emu(int((offset_x + left * scale) * 12700)),
                    Emu(int((offset_y + top * scale) * 12700)),
                    Emu(int(max(4.0, (right - left) * scale * 1.04 + 2) * 12700)),
                    Emu(int(max(4.0, (bottom - top) * scale) * 12700)),
                )
                frame = box.text_frame
                frame.word_wrap = False
                frame.auto_size = MSO_AUTO_SIZE.NONE
                frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
                for line_index, line in enumerate(lines):
                    paragraph = frame.paragraphs[0] if line_index == 0 else frame.add_paragraph()
                    if line_index + 1 < len(lines):
                        pitch = lines[line_index + 1]["bbox"][1] - line["bbox"][1]
                        if pitch > 1:
                            paragraph.line_spacing = Pt(round(pitch * scale, 2))
                    for span in line["spans"]:
                        if not span.get("text"):
                            continue
                        run = paragraph.add_run()
                        run.text = span["text"]
                        bold, italic, serif, mono = _span_style(span)
                        run.font.size = Pt(max(1.0, round(float(span.get("size", 11)) * scale, 1)))
                        run.font.bold = bold
                        run.font.italic = italic
                        run.font.name = _font_name(serif, mono)
                        red, green, blue = _int_to_rgb(int(span.get("color", 0)))
                        run.font.color.rgb = RGBColor(red, green, blue)
                text_boxes += 1
            single.close()
            job.progress(
                (position + 0.95 * (page_index + 1) / page_count) / len(sources),
                f"Building slide {page_index + 1} of {page_count}",
            )

        output = job.out_path(f"{source.stem}.pptx")
        presentation.save(str(output))
        job.add_output(output, pages=page_count, slides=page_count, textBoxes=text_boxes)
        if editable and text_boxes == 0:
            job.note(f"“{source.name}” has no selectable text, so its slides contain page images only.")
        document.close()
    job.stats.update(files=len(sources), editable=editable)


# --------------------------------------------------------------------------- PDF/A

PDFA_DEFINITION = """%!
% PDF/A definition generated for one conversion.
/ICCProfile ({icc}) def
[/_objdef {{icc_PDFA}} /type /stream /OBJ pdfmark
[{{icc_PDFA}} << /N 3 >> /PUT pdfmark
[{{icc_PDFA}} ICCProfile (r) file /PUT pdfmark
[/_objdef {{OutputIntent_PDFA}} /type /dict /OBJ pdfmark
[{{OutputIntent_PDFA}} <<
  /Type /OutputIntent
  /S /GTS_PDFA1
  /DestOutputProfile {{icc_PDFA}}
  /OutputConditionIdentifier (sRGB IEC61966-2.1)
  /Info (sRGB IEC61966-2.1)
>> /PUT pdfmark
[{{Catalog}} << /OutputIntents [ {{OutputIntent_PDFA}} ] >> /PUT pdfmark
"""


def _find_srgb_profile(job: Job, ghostscript: str) -> Path:
    configured = (job.env or {}).get("iccProfile")
    candidates: list[Path] = [Path(str(configured))] if configured else []
    binary = Path(ghostscript).resolve()
    candidates += [
        binary.parent.parent / "iccprofiles" / "srgb.icc",
        Path("/usr/share/color/icc/ghostscript/srgb.icc"),
        Path("/usr/share/color/icc/sRGB.icc"),
        Path("/usr/share/color/icc/colord/sRGB.icc"),
    ]
    for root in (Path("/usr/share/ghostscript"), Path("/usr/local/share/ghostscript"), Path("/opt/homebrew/share/ghostscript")):
        if root.is_dir():
            candidates += sorted(root.glob("*/iccprofiles/srgb.icc"), reverse=True)
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    # Last resort: build a standard sRGB profile with LittleCMS.
    from PIL import ImageCms

    profile = job.scratch("icc") / "srgb.icc"
    profile.write_bytes(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    return profile


def read_pdfa_claim(path: Path, password: str = "") -> tuple[str, str]:
    """The PDF/A part and conformance a file declares in its XMP metadata ('' when absent)."""
    try:
        with pikepdf.open(path, password=password) as pdf:
            with pdf.open_metadata(set_pikepdf_as_editor=False) as metadata:
                return str(metadata.get("pdfaid:part") or ""), str(metadata.get("pdfaid:conformance") or "")
    except Exception:
        return "", ""


def pdf_to_pdfa(job: Job) -> None:
    ghostscript = find_program(job, "ghostscript")
    if not ghostscript:
        raise EngineError(
            "TOOL_UNAVAILABLE",
            "PDF/A conversion needs Ghostscript, which is not installed on this server.",
            requires="ghostscript",
        )
    level = opt_str(job.options, "conformance", "2b", ["1b", "2b", "3b"])
    part = level[0]
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        document = open_pdf(source)  # validates the file and the password first
        page_count = document.page_count
        document.close()
        work = job.scratch("pdfa")
        profile = _find_srgb_profile(job, ghostscript)
        definition = work / "pdfa_def.ps"
        definition.write_text(PDFA_DEFINITION.format(icc=profile.as_posix().replace("(", "\\(").replace(")", "\\)")), encoding="ascii", errors="replace")
        staged = work / "input.pdf"
        staged.write_bytes(source.path.read_bytes())
        produced = work / "output.pdf"
        arguments = [
            ghostscript,
            f"-dPDFA={part}",
            "-dBATCH",
            "-dNOPAUSE",
            "-dQUIET",
            "-dSAFER",
            f"--permit-file-read={profile.as_posix()}",
            "-sDEVICE=pdfwrite",
            "-sColorConversionStrategy=RGB",
            "-dPDFACompatibilityPolicy=1",
            "-dEmbedAllFonts=true",
            "-dSubsetFonts=true",
            "-dAutoRotatePages=/None",
            f"-sOutputFile={produced.as_posix()}",
        ]
        if source.password:
            arguments.append(f"-sPDFPassword={source.password}")
        arguments += [definition.as_posix(), staged.as_posix()]
        base = position / len(sources)
        job.progress(base + 0.1 / len(sources), f"Converting {source.name} to PDF/A-{level}")
        result = run_program(arguments, timeout=float((job.env or {}).get("ghostscriptTimeout") or 600), cwd=work)

        if result.returncode != 0 or not produced.exists() or produced.stat().st_size == 0:
            tail = " ".join((result.stderr or result.stdout or "").strip().splitlines()[-2:])[:240]
            raise EngineError("CONVERSION_FAILED", f"“{source.name}” could not be converted to PDF/A.", detail=tail)
        claimed_part, claimed_conformance = read_pdfa_claim(produced)
        if claimed_part != part:
            # Ghostscript drops the PDF/A claim when it meets content it cannot make conformant.
            reason = " ".join(line.strip() for line in (result.stderr or "").splitlines() if "PDF/A" in line)[:300]
            raise EngineError(
                "CONVERSION_FAILED",
                f"“{source.name}” contains content that cannot be represented in PDF/A-{level}, so no conformant file could be produced."
                + (f" Details: {reason}" if reason else ""),
            )
        warnings = [line.strip() for line in (result.stderr or "").splitlines() if line.strip() and "PDF/A" in line]
        if warnings:
            job.note("Some content was adjusted to meet PDF/A rules: " + "; ".join(dict.fromkeys(warnings))[:400])
        output = job.out_path(f"{source.stem}-pdfa-{level}.pdf")
        produced.replace(output)
        job.add_output(output, pages=page_count, conformance=f"PDF/A-{claimed_part}{(claimed_conformance or 'B').lower()}")
        job.progress(base + 0.98 / len(sources), f"Converted {position + 1} of {len(sources)} files")
    job.stats.update(files=len(sources), conformance=f"PDF/A-{level}")
    job.note("The file declares PDF/A conformance and embeds fonts and an sRGB output intent. For regulated archives, confirm it with a validator such as veraPDF.")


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
