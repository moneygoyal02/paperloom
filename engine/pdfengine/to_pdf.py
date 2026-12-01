"""Convert to PDF: images, Word, Excel, PowerPoint, HTML (basic renderer), TXT, EPUB."""

from __future__ import annotations

import csv
import html
import io
import re
import shutil
import zipfile
from datetime import date, datetime, time
from pathlib import Path
from typing import Any

import pymupdf
from PIL import Image, ImageOps, UnidentifiedImageError

from .core import (
    EngineError,
    InputFile,
    Job,
    find_program,
    font_candidates,
    opt_bool,
    opt_float,
    opt_str,
    paper_size,
    remove_tree,
    run_program,
    save_pdf,
    split_font_runs,
    to_points,
    warn,
    MAX_PAGE_SIDE_PT,
)

Image.MAX_IMAGE_PIXELS = 250_000_000
MARGIN_PRESETS = {"none": 0.0, "small": 20.0, "big": 50.0}
EXIF_ROTATION = {1: 0, 3: 180, 6: 270, 8: 90}


# --------------------------------------------------------------------------- images


def _png_bytes(image: Image.Image) -> bytes:
    if image.mode in {"I;16", "I;16B", "I;16L", "I", "F"}:
        image = image.point(lambda value: value / 256).convert("L") if image.mode != "F" else image.convert("L")
    elif image.mode not in {"1", "L", "LA", "P", "RGB", "RGBA"}:
        image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _image_frames(source: InputFile) -> list[dict[str, Any]]:
    """Decode an image file into embeddable frames (one per page; multi-page TIFF gives several)."""
    try:
        with Image.open(source.path) as probe:
            probe.verify()
        image = Image.open(source.path)
        image.load()  # decodes the pixels, which is what exposes truncated or damaged files
    except Image.DecompressionBombError:
        raise EngineError("LIMIT_EXCEEDED", f"“{source.name}” has too many pixels to convert safely.", file=source.name) from None
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise EngineError("CORRUPT_FILE", f"“{source.name}” is not a readable image. It may be damaged.", file=source.name, index=source.index) from None

    frames: list[dict[str, Any]] = []
    try:
        image_format = (image.format or "").upper()
        dpi = image.info.get("dpi") or (72, 72)
        try:
            dpi = (float(dpi[0]), float(dpi[1]))
        except Exception:
            dpi = (72.0, 72.0)
        if not (36 <= dpi[0] <= 2400 and 36 <= dpi[1] <= 2400):
            dpi = (72.0, 72.0)

        if image_format in {"JPEG", "MPO"}:
            orientation = image.getexif().get(0x0112, 1)
            if orientation in EXIF_ROTATION and image.mode in {"L", "RGB", "CMYK"}:
                # Embed the original JPEG stream untouched; orientation is applied as a page-level rotation.
                rotation = EXIF_ROTATION[orientation]
                width, height = image.size
                if rotation in (90, 270):
                    width, height = height, width
                    dpi = (dpi[1], dpi[0])
                frames.append({"stream": source.path.read_bytes(), "width": width, "height": height, "dpi": dpi, "rotate": rotation})
            else:
                upright = ImageOps.exif_transpose(image).convert("RGB")
                buffer = io.BytesIO()
                upright.save(buffer, format="JPEG", quality=95, subsampling=0)
                frames.append({"stream": buffer.getvalue(), "width": upright.width, "height": upright.height, "dpi": dpi, "rotate": 0})
        else:
            frame_total = getattr(image, "n_frames", 1) if image_format == "TIFF" else 1
            for frame_index in range(min(frame_total, 500)):
                if frame_total > 1:
                    image.seek(frame_index)
                frame = ImageOps.exif_transpose(image) or image
                if image_format == "PNG" and frame is image and image.mode in {"1", "L", "LA", "P", "RGB", "RGBA"} and frame_total == 1:
                    stream = source.path.read_bytes()
                else:
                    stream = _png_bytes(frame.copy())
                frames.append({"stream": stream, "width": frame.width, "height": frame.height, "dpi": dpi, "rotate": 0})
    except EngineError:
        raise
    except Exception:
        raise EngineError("CORRUPT_FILE", f"“{source.name}” could not be decoded. It may be damaged.", file=source.name, index=source.index) from None
    finally:
        image.close()
    return frames


def _add_image_page(document: pymupdf.Document, frame: dict[str, Any], page_size: str, orientation: str, margin: float) -> None:
    pixel_width, pixel_height = frame["width"], frame["height"]
    if page_size == "fit":
        width = pixel_width * 72.0 / frame["dpi"][0]
        height = pixel_height * 72.0 / frame["dpi"][1]
        limit = MAX_PAGE_SIDE_PT - 2 * margin
        shrink = min(1.0, limit / width, limit / height)
        width, height = max(3.0, width * shrink), max(3.0, height * shrink)
        page = document.new_page(width=width + 2 * margin, height=height + 2 * margin)
        target = pymupdf.Rect(margin, margin, margin + width, margin + height)
    else:
        chosen = orientation
        if chosen == "auto":
            chosen = "landscape" if pixel_width > pixel_height else "portrait"
        page_width, page_height = paper_size(page_size, chosen)
        page = document.new_page(width=page_width, height=page_height)
        available_width = page_width - 2 * margin
        available_height = page_height - 2 * margin
        scale = min(available_width / pixel_width, available_height / pixel_height)
        width, height = pixel_width * scale, pixel_height * scale
        left = (page_width - width) / 2
        top = (page_height - height) / 2
        target = pymupdf.Rect(left, top, left + width, top + height)
    page.insert_image(target, stream=frame["stream"], rotate=frame["rotate"], keep_proportion=True)


def images_to_pdf(job: Job) -> None:
    options = job.options
    page_size = opt_str(options, "pageSize", "fit", ["fit", "a4", "letter", "a3", "a5", "legal"])
    orientation = opt_str(options, "orientation", "auto", ["auto", "portrait", "landscape"])
    margin = MARGIN_PRESETS[opt_str(options, "margin", "none", list(MARGIN_PRESETS))]
    merge = opt_bool(options, "merge", True)
    sources = job.main_inputs()
    if not sources:
        raise EngineError("INVALID_OPTIONS", "Add at least one image.")

    combined = pymupdf.open() if merge else None
    for position, source in enumerate(sources):
        frames = _image_frames(source)
        document = combined if combined is not None else pymupdf.open()
        for frame in frames:
            _add_image_page(document, frame, page_size, orientation, margin)
        if combined is None:
            output = job.out_path(f"{source.stem}.pdf")
            save_pdf(document, output)
            job.add_output(output, pages=document.page_count)
            document.close()
        job.progress(0.92 * (position + 1) / len(sources), f"Added {position + 1} of {len(sources)} images")

    if combined is not None:
        name = f"{sources[0].stem}.pdf" if len(sources) == 1 else "images.pdf"
        output = job.out_path(name)
        save_pdf(combined, output)
        job.add_output(output, pages=combined.page_count)
        job.stats.update(pages=combined.page_count)
        combined.close()
    job.stats.update(images=len(sources))


# --------------------------------------------------------------------------- HTML rendering used by the fallbacks

DOCUMENT_CSS = """
body { font-family: sans-serif; font-size: 11pt; line-height: 1.4; color: #111; }
h1 { font-size: 20pt; margin: 14pt 0 8pt; }
h2 { font-size: 16pt; margin: 12pt 0 6pt; }
h3 { font-size: 13pt; margin: 10pt 0 5pt; }
p { margin: 0 0 7pt; }
table { border-collapse: collapse; margin: 6pt 0 12pt; }
td, th { border: 0.5pt solid #999; padding: 2pt 4pt; vertical-align: top; }
img { max-width: 100%; }
"""


def _wrap_html(body: str, css: str, page: str, landscape: bool, margin_mm: float, title: str = "") -> str:
    page_rule = f"@page {{ size: {page} {'landscape' if landscape else 'portrait'}; margin: {margin_mm:g}mm; }}"
    return (
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\">"
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\">"
        f"<title>{html.escape(title)}</title><style>{page_rule}{css}</style></head><body>{body}</body></html>"
    )


def story_to_pdf(markup: str, output: Path, width: float, height: float, margin: float, css: str | None = None) -> int:
    """Lay out HTML with MuPDF's built-in engine (no JavaScript, limited CSS)."""
    story = pymupdf.Story(html=markup, user_css=css)
    writer = pymupdf.DocumentWriter(str(output))
    media_box = pymupdf.Rect(0, 0, width, height)
    content_box = pymupdf.Rect(margin, margin, width - margin, height - margin)
    pages = 0
    more = 1
    while more and pages < 5000:
        device = writer.begin_page(media_box)
        more, _ = story.place(content_box)
        story.draw(device)
        writer.end_page()
        pages += 1
    writer.close()
    return pages


def render_generated_html(job: Job, body: str, output: Path, *, css: str = DOCUMENT_CSS, page: str = "a4", landscape: bool = False, margin_mm: float = 15, title: str = "") -> str:
    """Render HTML produced by the engine itself. Chromium when present, MuPDF otherwise."""
    chrome = find_program(job, "chrome")
    if chrome:
        work = job.scratch("html")
        profile = job.short_scratch("cr")
        try:
            document = work / "document.html"
            document.write_text(_wrap_html(body, css, page.upper() if page != "letter" else "Letter", landscape, margin_mm, title), encoding="utf-8")
            arguments = [
                chrome,
                "--headless",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                "--disable-background-networking",
                "--no-pdf-header-footer",
                "--print-to-pdf-no-header",
                f"--user-data-dir={profile}",
                f"--print-to-pdf={output}",
            ]
            if (job.env or {}).get("chromeNoSandbox"):
                arguments.append("--no-sandbox")
            arguments.append(document.as_uri())
            run_program(arguments, timeout=150)
            if output.exists() and output.stat().st_size > 0:
                return "chromium"
            warn("Chromium produced no PDF for generated HTML; falling back to the basic renderer.")
        except EngineError as error:
            warn(f"Chromium failed for generated HTML ({error.code}: {error.message}); falling back to the basic renderer.")
        finally:
            remove_tree(work)
            remove_tree(profile)
    width, height = paper_size(page, "landscape" if landscape else "portrait")
    story_to_pdf(f"<html><body>{body}</body></html>", output, width, height, to_points(margin_mm, "mm"), css)
    return "mupdf"


# --------------------------------------------------------------------------- office documents

OFFICE_FAMILIES: dict[str, dict[str, Any]] = {
    "word": {"label": "Word", "extensions": ["docx", "doc", "odt", "rtf", "docm", "dotx", "dot"], "filter": "writer_pdf_Export", "builtin": ["docx", "docm", "dotx"]},
    "excel": {"label": "Excel", "extensions": ["xlsx", "xls", "ods", "csv", "xlsm", "xltx"], "filter": "calc_pdf_Export", "builtin": ["xlsx", "xlsm", "xltx", "xls", "csv"]},
    "powerpoint": {"label": "PowerPoint", "extensions": ["pptx", "ppt", "odp", "ppsx", "pptm", "pps"], "filter": "impress_pdf_Export", "builtin": ["pptx", "ppsx", "pptm"]},
}


# Settings for the throw-away LibreOffice profile of a conversion task: never run macros,
# never follow links to external content (no outbound requests on behalf of a document).
_LIBREOFFICE_HARDENING = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>
</oor:items>
"""


class _OfficeProfile:
    """The private, hardened LibreOffice profile of one task.

    Building a profile is the slow part of starting LibreOffice (many seconds), so the
    files of a task share one: the second file of a batch converts several times faster
    than the first. A profile is never shared between tasks, lives on a short temporary
    path, and is replaced after a failed run because its state is unknown then.
    """

    def __init__(self, job: Job) -> None:
        self._job = job
        self._path: Path | None = None

    def path(self) -> Path:
        if self._path is None:
            self._path = self._job.short_scratch("lo")
            settings = self._path / "user"
            settings.mkdir(parents=True)
            (settings / "registrymodifications.xcu").write_text(_LIBREOFFICE_HARDENING, encoding="utf-8")
        return self._path

    def discard(self) -> None:
        if self._path is not None:
            remove_tree(self._path)
            self._path = None


def _libreoffice_convert(job: Job, soffice: str, profile: Path, staged: Path, output: Path, family: str) -> None:
    work = job.scratch("office")
    try:
        target_directory = work / "out"
        target_directory.mkdir()
        convert = f"pdf:{OFFICE_FAMILIES[family]['filter']}"
        if family == "excel" and opt_bool(job.options, "fitSheetOnPage", False):
            convert += ':{"SinglePageSheets":{"type":"boolean","value":"true"}}'
        arguments = [
            soffice,
            "--headless",
            "--invisible",
            "--norestore",
            "--nologo",
            "--nodefault",
            "--nolockcheck",
            "--nofirststartwizard",
            f"-env:UserInstallation={profile.as_uri()}",
            "--convert-to",
            convert,
            "--outdir",
            str(target_directory),
            str(staged),
        ]
        timeout = float((job.env or {}).get("officeTimeout") or 180)
        result = run_program(arguments, timeout=timeout)
        produced = target_directory / f"{staged.stem}.pdf"
        if not produced.exists() or produced.stat().st_size == 0:
            detail = (result.stderr or result.stdout or "").strip().splitlines()[-1:] or [""]
            raise EngineError(
                "CONVERSION_FAILED",
                "The document could not be converted. It may be damaged, password protected or in an unsupported format.",
                detail=detail[0][:200],
            )
        shutil.move(str(produced), str(output))
    finally:
        remove_tree(work)


def _read_text_file(path: Path) -> str:
    data = path.read_bytes()
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", "replace")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", "replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        pass
    if data[:2000].count(b"\x00") > len(data[:2000]) // 4:
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    return data.decode("cp1252", "replace")


def _csv_rows(path: Path) -> list[list[str]]:
    text = _read_text_file(path)
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    return [row for row in csv.reader(io.StringIO(text), dialect)]


def _format_number(value: float, number_format: str) -> str:
    number_format = number_format or "General"
    if "%" in number_format:
        decimals = len(number_format.split(".")[1].rstrip("%")) if "." in number_format else 0
        return f"{value * 100:.{decimals}f}%"
    if number_format == "General" or "0" not in number_format:
        return str(int(value)) if float(value).is_integer() and abs(value) < 1e15 else f"{value:.10g}"
    decimals = 0
    match = re.search(r"\.(0+)", number_format)
    if match:
        decimals = len(match.group(1))
    grouping = "," if "#,##" in number_format or ",0" in number_format else ""
    return f"{value:{grouping}.{decimals}f}"


def _cell_text(cell: Any) -> str:
    value = cell.value
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M") if (value.hour or value.minute or value.second) else value.strftime("%Y-%m-%d")
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, (int, float)):
        return _format_number(float(value), getattr(cell, "number_format", "General"))
    return str(value)


def _argb_to_css(color: Any) -> str | None:
    value = getattr(color, "rgb", None)
    if isinstance(value, str) and len(value) == 8 and value.upper() != "00000000":
        return f"#{value[2:]}"
    return None


def _sheet_table(sheet: Any, job: Job) -> tuple[str, float]:
    """One worksheet as an HTML table; returns the markup and the sheet's width in characters."""
    from openpyxl.utils import get_column_letter

    max_row = min(sheet.max_row or 0, 5000)
    max_column = min(sheet.max_column or 0, 80)
    if (sheet.max_row or 0) > max_row or (sheet.max_column or 0) > max_column:
        job.note(f"Sheet “{sheet.title}” is very large; only the first {max_row} rows and {max_column} columns were converted. Install LibreOffice for full conversion.")
    rows = list(sheet.iter_rows(min_row=1, max_row=max_row, max_col=max_column))
    while rows and all(cell.value in (None, "") for cell in rows[-1]):
        rows.pop()
    if not rows:
        return "", 0.0
    used_columns = max((index + 1 for row in rows for index, cell in enumerate(row) if cell.value not in (None, "")), default=0)
    if used_columns == 0:
        return "", 0.0

    spans: dict[tuple[int, int], tuple[int, int]] = {}
    hidden: set[tuple[int, int]] = set()
    for merged in sheet.merged_cells.ranges:
        spans[(merged.min_row, merged.min_col)] = (merged.max_row - merged.min_row + 1, merged.max_col - merged.min_col + 1)
        for row_index in range(merged.min_row, merged.max_row + 1):
            for column_index in range(merged.min_col, merged.max_col + 1):
                if (row_index, column_index) != (merged.min_row, merged.min_col):
                    hidden.add((row_index, column_index))

    widths = [float(sheet.column_dimensions[get_column_letter(index)].width or 8.43) for index in range(1, used_columns + 1)]
    total_width = sum(widths) or 1.0
    parts = ["<table>", "".join(f'<col style="width:{width * 100 / total_width:.2f}%">' for width in widths)]
    for row in rows:
        parts.append("<tr>")
        for cell in row[:used_columns]:
            if (cell.row, cell.column) in hidden:
                continue
            styles: list[str] = []
            font = cell.font
            if font is not None:
                if font.bold:
                    styles.append("font-weight:bold")
                if font.italic:
                    styles.append("font-style:italic")
                color = _argb_to_css(font.color) if font.color is not None else None
                if color:
                    styles.append(f"color:{color}")
            fill = cell.fill
            if fill is not None and fill.fill_type == "solid":
                background = _argb_to_css(fill.fgColor)
                if background:
                    styles.append(f"background-color:{background}")
            horizontal = cell.alignment.horizontal if cell.alignment is not None else None
            if horizontal in {"left", "center", "right"}:
                styles.append(f"text-align:{horizontal}")
            elif isinstance(cell.value, (int, float)) and not isinstance(cell.value, bool):
                styles.append("text-align:right")
            attributes = f' style="{";".join(styles)}"' if styles else ""
            row_span, column_span = spans.get((cell.row, cell.column), (1, 1))
            if row_span > 1:
                attributes += f' rowspan="{row_span}"'
            if column_span > 1:
                attributes += f' colspan="{min(column_span, used_columns)}"'
            parts.append(f"<td{attributes}>{html.escape(_cell_text(cell)).replace(chr(10), '<br>')}</td>")
        parts.append("</tr>")
    parts.append("</table>")
    return "".join(parts), total_width


SPREADSHEET_CSS = DOCUMENT_CSS + "body { font-size: 8.5pt; } table { width: 100%; table-layout: fixed; } td { word-wrap: break-word; overflow-wrap: anywhere; } h2 { font-size: 12pt; }"


def _plain_table(rows: list[list[str]]) -> str:
    cells = "".join("<tr>" + "".join(f"<td>{html.escape(str(value))}</td>" for value in row) + "</tr>" for row in rows[:5000])
    return f"<table>{cells}</table>"


def _spreadsheet_builtin(job: Job, source: InputFile, staged: Path, output: Path) -> str:
    sections: list[str] = []
    widest = 0.0
    extension = staged.suffix.lower().lstrip(".")
    if extension == "csv":
        rows = _csv_rows(staged)
        if not rows:
            raise EngineError("EMPTY_FILE", f"“{source.name}” has no data.")
        sections.append(_plain_table(rows))
        widest = max((len(row) for row in rows), default=1) * 12.0
    elif extension == "xls":
        import xlrd

        try:
            book = xlrd.open_workbook(str(staged))
        except Exception:
            raise EngineError("CORRUPT_FILE", f"“{source.name}” is not a readable Excel workbook.", file=source.name) from None
        for sheet in book.sheets():
            rows = [[str(sheet.cell_value(row, column)) for column in range(min(sheet.ncols, 80))] for row in range(min(sheet.nrows, 5000))]
            if rows:
                sections.append(f"<h2>{html.escape(sheet.name)}</h2>{_plain_table(rows)}")
                widest = max(widest, min(sheet.ncols, 80) * 12.0)
    else:
        import openpyxl

        try:
            book = openpyxl.load_workbook(str(staged), data_only=True)
        except Exception:
            raise EngineError("CORRUPT_FILE", f"“{source.name}” is not a readable Excel workbook. It may be damaged or password protected.", file=source.name) from None
        for sheet in book.worksheets:
            if sheet.sheet_state != "visible":
                continue
            table, width = _sheet_table(sheet, job)
            if table:
                heading = f"<h2>{html.escape(sheet.title)}</h2>" if len(book.worksheets) > 1 else ""
                sections.append(f'<div style="page-break-after: always">{heading}{table}</div>')
                widest = max(widest, width)
        book.close()
    if not sections:
        raise EngineError("EMPTY_FILE", f"“{source.name}” has no data to convert.")
    return render_generated_html(job, "".join(sections), output, css=SPREADSHEET_CSS, landscape=widest > 95, margin_mm=10, title=source.stem)


def _document_builtin(job: Job, source: InputFile, staged: Path, output: Path) -> str:
    import mammoth

    try:
        with open(staged, "rb") as handle:
            converted = mammoth.convert_to_html(handle)
    except Exception:
        raise EngineError("CORRUPT_FILE", f"“{source.name}” is not a readable Word document. It may be damaged or password protected.", file=source.name) from None
    if not converted.value.strip():
        raise EngineError("EMPTY_FILE", f"“{source.name}” has no content to convert.")
    return render_generated_html(job, converted.value, output, margin_mm=20, title=source.stem)


EMU_PER_POINT = 12700.0


def _slide_runs_html(text_frame: Any, default_size: float, default_bold: bool) -> str:
    from pptx.enum.text import PP_ALIGN

    alignments = {PP_ALIGN.CENTER: "center", PP_ALIGN.RIGHT: "right", PP_ALIGN.JUSTIFY: "justify"}
    paragraphs: list[str] = []
    for paragraph in text_frame.paragraphs:
        pieces: list[str] = []
        for run in paragraph.runs:
            if not run.text:
                continue
            font = run.font
            styles = [f"font-size:{(font.size.pt if font.size else default_size):.1f}pt"]
            if font.bold or (font.bold is None and default_bold):
                styles.append("font-weight:bold")
            if font.italic:
                styles.append("font-style:italic")
            if font.underline:
                styles.append("text-decoration:underline")
            try:
                if font.color is not None and font.color.type is not None and font.color.rgb is not None:
                    styles.append(f"color:#{font.color.rgb}")
            except (AttributeError, TypeError):
                pass
            pieces.append(f'<span style="{";".join(styles)}">{html.escape(run.text)}</span>')
        if not pieces:
            paragraphs.append(f'<p style="font-size:{default_size * 0.5:.1f}pt">&nbsp;</p>')
            continue
        alignment = alignments.get(paragraph.alignment, "left")
        indent = 14 * (paragraph.level or 0)
        paragraphs.append(f'<p style="margin:0 0 4pt {indent}pt;text-align:{alignment}">{"".join(pieces)}</p>')
    return "".join(paragraphs)


def _rgb_or_none(fill: Any) -> tuple[float, float, float] | None:
    try:
        if fill is not None and fill.type == 1 and fill.fore_color.type is not None and fill.fore_color.rgb is not None:
            value = fill.fore_color.rgb
            return (value[0] / 255.0, value[1] / 255.0, value[2] / 255.0)
    except (AttributeError, TypeError, ValueError):
        pass
    return None


def _presentation_builtin(job: Job, source: InputFile, staged: Path, output: Path) -> str:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER
    from pptx.util import Emu

    try:
        presentation = Presentation(str(staged))
    except Exception:
        raise EngineError("CORRUPT_FILE", f"“{source.name}” is not a readable PowerPoint file. It may be damaged or password protected.", file=source.name) from None
    width = (presentation.slide_width or Emu(9144000)) / EMU_PER_POINT
    height = (presentation.slide_height or Emu(6858000)) / EMU_PER_POINT
    document = pymupdf.open()
    skipped_media = 0
    title_kinds = {PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE}

    def draw_shape(page: pymupdf.Page, shape: Any, scale_x: float, scale_y: float, offset_x: float, offset_y: float) -> None:
        nonlocal skipped_media
        if shape.left is None or shape.top is None or shape.width is None or shape.height is None:
            return
        left = offset_x + shape.left / EMU_PER_POINT * scale_x
        top = offset_y + shape.top / EMU_PER_POINT * scale_y
        box = pymupdf.Rect(left, top, left + shape.width / EMU_PER_POINT * scale_x, top + shape.height / EMU_PER_POINT * scale_y)
        if box.is_empty:
            return
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            transform = shape._element.find(".//{http://schemas.openxmlformats.org/drawingml/2006/main}xfrm")
            child_offset = transform.find("{http://schemas.openxmlformats.org/drawingml/2006/main}chOff") if transform is not None else None
            child_extent = transform.find("{http://schemas.openxmlformats.org/drawingml/2006/main}chExt") if transform is not None else None
            inner_x = inner_y = 1.0
            origin_x = origin_y = 0.0
            if child_offset is not None and child_extent is not None and int(child_extent.get("cx") or 0) and int(child_extent.get("cy") or 0):
                inner_x = shape.width / int(child_extent.get("cx"))
                inner_y = shape.height / int(child_extent.get("cy"))
                origin_x = int(child_offset.get("x") or 0) / EMU_PER_POINT
                origin_y = int(child_offset.get("y") or 0) / EMU_PER_POINT
            for child in shape.shapes:
                draw_shape(page, child, scale_x * inner_x, scale_y * inner_y, left - origin_x * scale_x * inner_x, top - origin_y * scale_y * inner_y)
            return
        if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
            try:
                page.insert_image(box, stream=shape.image.blob, keep_proportion=False)
            except Exception:
                skipped_media += 1
            return
        if getattr(shape, "has_table", False) and shape.has_table:
            rows = "".join(
                "<tr>" + "".join(f'<td style="border:0.5pt solid #888;padding:2pt 4pt;font-size:11pt">{html.escape(cell.text)}</td>' for cell in row.cells) + "</tr>"
                for row in shape.table.rows
            )
            page.insert_htmlbox(box, f'<table style="border-collapse:collapse;width:100%">{rows}</table>', scale_low=0.2)
            return
        if getattr(shape, "has_chart", False) and shape.has_chart:
            skipped_media += 1
            return
        if shape.shape_type == MSO_SHAPE_TYPE.AUTO_SHAPE or shape.shape_type == MSO_SHAPE_TYPE.FREEFORM:
            fill = _rgb_or_none(getattr(shape, "fill", None))
            if fill is not None:
                name = str(getattr(shape, "auto_shape_type", "") or "")
                if "OVAL" in name:
                    page.draw_oval(box, color=None, fill=fill)
                else:
                    page.draw_rect(box, color=None, fill=fill)
        if getattr(shape, "has_text_frame", False) and shape.has_text_frame and shape.text_frame.text.strip():
            default_size, default_bold = 18.0, False
            if shape.is_placeholder:
                kind = shape.placeholder_format.type
                if kind in title_kinds:
                    default_size, default_bold = 36.0, True
                elif kind == PP_PLACEHOLDER.SUBTITLE:
                    default_size = 22.0
                elif kind == PP_PLACEHOLDER.BODY or kind == PP_PLACEHOLDER.OBJECT:
                    default_size = 20.0
            markup = _slide_runs_html(shape.text_frame, default_size * min(scale_x, scale_y), default_bold)
            inner = box + (5, 3, -5, -3)
            if not inner.is_empty:
                page.insert_htmlbox(inner, f'<div style="font-family:sans-serif;color:#1f1f1f">{markup}</div>', scale_low=0.2)

    slides = list(presentation.slides)
    if not slides:
        raise EngineError("EMPTY_FILE", f"“{source.name}” has no slides.")
    for index, slide in enumerate(slides):
        page = document.new_page(width=width, height=height)
        background = None
        try:
            background = _rgb_or_none(slide.background.fill)
        except Exception:
            background = None
        if background is not None:
            page.draw_rect(page.rect, color=None, fill=background)
        for shape in slide.shapes:
            try:
                draw_shape(page, shape, 1.0, 1.0, 0.0, 0.0)
            except Exception:
                skipped_media += 1
        job.progress(0.1 + 0.8 * (index + 1) / len(slides), f"Rendering slide {index + 1} of {len(slides)}")
    if skipped_media:
        job.note(f"{skipped_media} element(s) such as charts or vector drawings could not be drawn by the built-in converter.")
    save_pdf(document, output)
    document.close()
    return "builtin"


BUILTIN_CONVERTERS = {"word": _document_builtin, "excel": _spreadsheet_builtin, "powerpoint": _presentation_builtin}


def _looks_like_office_file(staged: Path, extension: str) -> bool:
    with open(staged, "rb") as handle:
        head = handle.read(8)
    if extension in {"docx", "docm", "dotx", "xlsx", "xlsm", "xltx", "pptx", "ppsx", "pptm", "odt", "ods", "odp"}:
        return head.startswith(b"PK")
    if extension in {"doc", "dot", "xls", "ppt", "pps"}:
        return head.startswith(b"\xd0\xcf\x11\xe0") or head.startswith(b"PK") or head.startswith(b"{\\rtf")
    if extension == "rtf":
        return head.startswith(b"{\\rtf")
    return True


def office_to_pdf(job: Job, family: str) -> None:
    profile = _OfficeProfile(job)
    try:
        _convert_office_files(job, family, profile)
    finally:
        profile.discard()


def _convert_office_files(job: Job, family: str, profile: _OfficeProfile) -> None:
    spec = OFFICE_FAMILIES[family]
    soffice = find_program(job, "soffice")
    sources = job.main_inputs()
    engines: set[str] = set()

    for position, source in enumerate(sources):
        extension = source.extension
        if extension not in spec["extensions"]:
            raise EngineError(
                "UNSUPPORTED_FILE",
                f"“{source.name}” is not a {spec['label']} file. Supported types: {', '.join('.' + item for item in spec['extensions'])}.",
                file=source.name,
            )
        work = job.scratch("stage")
        staged = work / f"input.{extension}"
        shutil.copyfile(source.path, staged)
        if not _looks_like_office_file(staged, extension):
            raise EngineError("CORRUPT_FILE", f"“{source.name}” does not look like a real .{extension} file.", file=source.name, index=source.index)
        output = job.out_path(f"{source.stem}.pdf")
        base = position / len(sources)
        job.progress(base + 0.15 / len(sources), f"Converting {source.name}")

        engine = ""
        if soffice:
            try:
                _libreoffice_convert(job, soffice, profile.path(), staged, output, family)
                engine = "libreoffice"
            except EngineError as error:
                profile.discard()
                warn(f"LibreOffice failed on a .{extension} file ({error.code}: {error.message} {error.detail or ''}).")
                if extension not in spec["builtin"] or error.code == "TIMEOUT":
                    raise
                job.note("LibreOffice could not convert this file; the built-in converter was used instead.")
        if not engine:
            if extension not in spec["builtin"]:
                raise EngineError(
                    "TOOL_UNAVAILABLE",
                    f".{extension} files need LibreOffice, which is not installed on this server. Save the file as .{spec['builtin'][0]} and try again.",
                    requires="libreoffice",
                )
            engine = BUILTIN_CONVERTERS[family](job, source, staged, output)
            job.note("Converted with the built-in converter: text, tables and images are kept, but complex layout may differ from the original. Install LibreOffice on the server for full fidelity.")
        remove_tree(work)

        try:
            check = pymupdf.open(str(output), filetype="pdf")
            page_count = check.page_count
            check.close()
        except Exception:
            page_count = 0
        if page_count == 0:
            raise EngineError("CONVERSION_FAILED", f"“{source.name}” could not be converted to a valid PDF.")
        engines.add(engine)
        job.add_output(output, pages=page_count, engine=engine)
        job.progress(base + 0.98 / len(sources), f"Converted {position + 1} of {len(sources)} files")
    job.stats.update(files=len(sources), engine=", ".join(sorted(engines)))


# --------------------------------------------------------------------------- HTML (basic renderer)


def html_to_pdf_basic(job: Job) -> None:
    """Fallback HTML renderer used when no Chromium is available on the host."""
    options = job.options
    markup = options.get("html")
    name = "page"
    if not markup:
        source = job.single_input()
        markup = _read_text_file(source.path)
        name = source.stem
    if not str(markup).strip():
        raise EngineError("EMPTY_FILE", "There is no HTML to convert.")
    page = opt_str(options, "pageSize", "a4", ["a3", "a4", "a5", "letter", "legal"])
    orientation = opt_str(options, "orientation", "portrait", ["portrait", "landscape"])
    margin = {"none": 0.0, "small": 10.0, "big": 20.0}[opt_str(options, "margin", "small", ["none", "small", "big"])]
    width, height = paper_size(page, orientation)
    output = job.out_path(f"{options.get('outputName') or name}.pdf")
    job.progress(0.3, "Laying out the page")
    # Scripts never run in this renderer; strip them so their source is not printed as text.
    cleaned = re.sub(r"<script\b.*?</script>", "", str(markup), flags=re.S | re.I)
    try:
        pages = story_to_pdf(cleaned, output, width, height, to_points(margin, "mm"))
    except Exception:
        raise EngineError("CONVERSION_FAILED", "This HTML could not be laid out by the basic renderer.") from None
    job.note("Rendered with the basic built-in engine (no JavaScript, limited CSS, remote images are not loaded). Install Chromium on the server for exact rendering.")
    job.stats.update(pages=pages, engine="mupdf")
    job.add_output(output, pages=pages)


# --------------------------------------------------------------------------- plain text


def _wrap_text_line(line: str, advance: Any, limit: float) -> list[str]:
    if not line:
        return [""]
    wrapped: list[str] = []
    current = ""
    current_width = 0.0
    for token in re.findall(r"\S+|\s+", line):
        token_width = sum(advance(character) for character in token)
        if current_width + token_width <= limit:
            current += token
            current_width += token_width
            continue
        if token.isspace():
            wrapped.append(current)
            current, current_width = "", 0.0
            continue
        if current.strip():
            wrapped.append(current.rstrip())
            current, current_width = "", 0.0
        elif current:
            token = current + token
            token_width = sum(advance(character) for character in token)
            current, current_width = "", 0.0
        while token_width > limit and len(token) > 1:
            width_so_far = 0.0
            cut = 0
            for cut, character in enumerate(token):
                step = advance(character)
                if width_so_far + step > limit and cut > 0:
                    break
                width_so_far += step
            else:
                cut = len(token)
            wrapped.append(token[:cut])
            token = token[cut:]
            token_width = sum(advance(character) for character in token)
        current, current_width = token, token_width
    wrapped.append(current)
    return wrapped


def txt_to_pdf(job: Job) -> None:
    options = job.options
    page_name = opt_str(options, "pageSize", "a4", ["a4", "letter", "legal", "a5", "a3"])
    orientation = opt_str(options, "orientation", "portrait", ["portrait", "landscape"])
    margin = to_points(opt_float(options, "margin", 20, 5, 60), "mm")
    family = opt_str(options, "font", "mono", ["sans", "serif", "mono"])
    size = opt_float(options, "fontSize", 11, 6, 36)
    leading = size * opt_float(options, "lineHeight", 1.3, 1.0, 2.5)
    width, height = paper_size(page_name, orientation)
    fonts = font_candidates(family)
    advances: dict[str, float] = {}

    def advance(character: str) -> float:
        cached = advances.get(character)
        if cached is None:
            chosen = fonts[0]
            for candidate in fonts:
                if candidate.has_glyph(ord(character)):
                    chosen = candidate
                    break
            cached = chosen.glyph_advance(ord(character)) * size
            advances[character] = cached
        return cached

    lines_per_page = max(1, int((height - 2 * margin) // leading))
    sources = job.main_inputs()
    for position, source in enumerate(sources):
        text = _read_text_file(source.path)
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"[\x00-\x08\x0b\x0e-\x1f\x7f]", "", text)
        if not text.strip():
            raise EngineError("EMPTY_FILE", f"“{source.name}” is empty, so there is nothing to convert.", file=source.name)

        pages: list[list[str]] = [[]]
        for section_index, section in enumerate(text.split("\f")):
            if section_index > 0 and pages[-1]:
                pages.append([])
            for raw_line in section.split("\n"):
                for piece in _wrap_text_line(raw_line.expandtabs(4), advance, width - 2 * margin):
                    if len(pages[-1]) >= lines_per_page:
                        pages.append([])
                    pages[-1].append(piece)
            if len(pages) > 5000:
                raise EngineError("LIMIT_EXCEEDED", f"“{source.name}” would need more than 5,000 pages. Split the text file and try again.")

        document = pymupdf.open()
        first_baseline = margin + size * 0.95
        for page_index, page_lines in enumerate(pages):
            page = document.new_page(width=width, height=height)
            writer = pymupdf.TextWriter(page.rect)
            baseline = first_baseline
            wrote = False
            for line in page_lines:
                if line.strip():
                    cursor = pymupdf.Point(margin, baseline)
                    for font, run in split_font_runs(line, fonts):
                        _, cursor = writer.append(cursor, run, font=font, fontsize=size)
                    wrote = True
                baseline += leading
            if wrote:
                writer.write_text(page)
            if page_index % 20 == 0:
                job.progress((position + 0.9 * (page_index + 1) / len(pages)) / len(sources), f"Writing page {page_index + 1} of {len(pages)}")
        document.set_metadata({"title": source.stem})
        output = job.out_path(f"{source.stem}.pdf")
        save_pdf(document, output)
        job.add_output(output, pages=document.page_count)
        document.close()
    job.stats.update(files=len(sources))


# --------------------------------------------------------------------------- EPUB


def epub_to_pdf(job: Job) -> None:
    options = job.options
    page_name = opt_str(options, "pageSize", "a5", ["a4", "a5", "letter", "a3", "legal"])
    orientation = opt_str(options, "orientation", "portrait", ["portrait", "landscape"])
    font_size = opt_float(options, "fontSize", 11, 6, 30)
    margin = opt_float(options, "margin", 15, 0, 50)
    width, height = paper_size(page_name, orientation)
    sources = job.main_inputs()

    for position, source in enumerate(sources):
        try:
            with zipfile.ZipFile(source.path) as archive:
                is_book = "META-INF/container.xml" in archive.namelist()
        except (zipfile.BadZipFile, OSError):
            is_book = False
        if not is_book:
            raise EngineError("CORRUPT_FILE", f"“{source.name}” is not a valid EPUB file.", file=source.name, index=source.index)
        try:
            pymupdf.mupdf.fz_set_user_css(f"@page {{ margin: {margin:g}mm; }}")
        except Exception:
            pass
        try:
            book = pymupdf.open(str(source.path), filetype="epub")
            if book.needs_pass:
                raise EngineError("UNSUPPORTED_FILE", f"“{source.name}” is DRM protected and cannot be converted.", file=source.name)
            book.layout(width=width, height=height, fontsize=font_size)
            page_count = book.page_count
        except EngineError:
            raise
        except Exception:
            raise EngineError("CORRUPT_FILE", f"“{source.name}” could not be read as an EPUB. It may be damaged or DRM protected.", file=source.name, index=source.index) from None
        if page_count == 0:
            raise EngineError("EMPTY_FILE", f"“{source.name}” has no readable content.")

        base = position / len(sources)
        job.progress(base + 0.3 / len(sources), f"Laying out {page_count} pages")
        outline = []
        try:
            outline = book.get_toc(simple=True)
        except Exception:
            outline = []
        document = pymupdf.open("pdf", book.convert_to_pdf())
        job.progress(base + 0.75 / len(sources), "Adding bookmarks and links")
        if outline:
            try:
                document.set_toc([entry for entry in outline if entry[2] <= document.page_count])
            except Exception:
                pass
        for page_index in range(min(page_count, document.page_count)):
            try:
                for link in book[page_index].get_links():
                    if link.get("kind") in (pymupdf.LINK_URI, pymupdf.LINK_GOTO):
                        document[page_index].insert_link(link)
            except Exception:
                continue
        metadata = book.metadata or {}
        document.set_metadata({"title": metadata.get("title") or source.stem, "author": metadata.get("author") or ""})
        book.close()
        output = job.out_path(f"{source.stem}.pdf")
        save_pdf(document, output)
        job.add_output(output, pages=document.page_count)
        document.close()
        job.progress(base + 0.98 / len(sources), f"Converted {position + 1} of {len(sources)} books")
    job.stats.update(files=len(sources))
