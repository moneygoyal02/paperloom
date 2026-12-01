"""Organize tools: merge, split, remove, extract, organize, rotate, page numbers, watermark, crop, repair."""

from __future__ import annotations

import io
import math
import re
from pathlib import Path
from typing import Any

import pikepdf
import pymupdf
from PIL import Image, ImageChops

from .core import (
    EngineError,
    InputFile,
    Job,
    apply_protection,
    draw_text_line,
    find_program,
    make_upright,
    font_candidates,
    open_pdf,
    opt_bool,
    opt_float,
    opt_int,
    opt_str,
    page_window,
    parse_color,
    parse_pages,
    plural,
    read_protection,
    run_program,
    save_pdf,
    text_width,
    to_points,
)

MAX_OUTPUT_FILES = 2000
GRID_POSITIONS = [f"{vertical}-{horizontal}" for vertical in ("top", "middle", "bottom") for horizontal in ("left", "center", "right")]


def _read_toc(document: pymupdf.Document) -> list[list[Any]]:
    try:
        return [[entry[0], entry[1], entry[2]] for entry in document.get_toc(simple=True)]
    except Exception:
        return []


def insert_page_list(target: pymupdf.Document, source: pymupdf.Document, pages: list[int]) -> None:
    """Append ``pages`` (0-based, any order, repeats allowed) copying consecutive runs in one call."""
    position = 0
    while position < len(pages):
        first = pages[position]
        last = first
        step = 0
        cursor = position + 1
        while cursor < len(pages):
            delta = pages[cursor] - last
            if step == 0 and delta in (1, -1):
                step = delta
            if step != 0 and delta == step:
                last = pages[cursor]
                cursor += 1
            else:
                break
        target.insert_pdf(source, from_page=first, to_page=last)
        position = cursor


# --------------------------------------------------------------------------- merge


def merge_pdf(job: Job) -> None:
    sources = job.main_inputs()
    if len(sources) < 2:
        raise EngineError("INVALID_OPTIONS", "Add at least two PDF files to merge.")
    file_bookmarks = opt_bool(job.options, "fileBookmarks", False)

    merged = pymupdf.open()
    outline: list[list[Any]] = []
    for position, source in enumerate(sources):
        document = open_pdf(source)
        if source.password or (document.metadata or {}).get("encryption"):
            job.note("At least one input was protected. The merged file is not password protected - use Protect PDF to lock it.")
        offset = merged.page_count
        merged.insert_pdf(document)
        level_shift = 0
        if file_bookmarks:
            outline.append([1, source.stem, offset + 1])
            level_shift = 1
        for level, title, page_number in _read_toc(document):
            outline.append([level + level_shift, title, page_number + offset if page_number > 0 else -1])
        document.close()
        job.progress(0.9 * (position + 1) / len(sources), f"Merged {position + 1} of {len(sources)} files")

    if outline:
        try:
            merged.set_toc(outline)
        except Exception:
            job.note("Bookmarks could not be carried over.")

    output = job.out_path("merged.pdf")
    job.progress(0.93, "Writing the merged PDF")
    save_pdf(merged, output)
    job.stats.update(pages=merged.page_count, files=len(sources))
    merged.close()
    job.add_output(output)


# --------------------------------------------------------------------------- split


def _chunk_bytes(document: pymupdf.Document, first: int, last: int) -> bytes:
    part = pymupdf.open()
    part.insert_pdf(document, from_page=first, to_page=last)
    data = part.tobytes(garbage=3, deflate=True, use_objstms=1)
    part.close()
    return data


def _groups_by_size(job: Job, document: pymupdf.Document, limit: int) -> list[list[int]]:
    """Largest consecutive page runs whose saved size stays under ``limit`` bytes."""
    groups: list[list[int]] = []
    page_count = document.page_count
    start = 0
    while start < page_count:
        if len(_chunk_bytes(document, start, start)) > limit:
            job.note(f"Page {start + 1} alone is larger than the size limit, so it is in a file of its own.")
            groups.append([start])
            start += 1
            continue
        low = start  # known to fit
        high = start
        step = 1
        while high < page_count - 1:
            candidate = min(page_count - 1, high + step)
            if len(_chunk_bytes(document, start, candidate)) <= limit:
                low = high = candidate
                step *= 2
            else:
                high = candidate
                break
        else:
            high = low
        # Binary search between the last fit (low) and the first miss (high).
        while high - low > 1:
            middle = (low + high) // 2
            if len(_chunk_bytes(document, start, middle)) <= limit:
                low = middle
            else:
                high = middle
        groups.append(list(range(start, low + 1)))
        start = low + 1
        job.progress(0.05 + 0.6 * start / page_count, f"Measuring pages ({start} of {page_count})")
    return groups


def _range_groups(options: dict, page_count: int) -> list[list[int]]:
    raw = options.get("ranges")
    groups: list[list[int]] = []
    if isinstance(raw, list):
        for entry in raw:
            if isinstance(entry, dict):
                first = entry.get("from") or 1
                last = entry.get("to") or page_count
                groups.append(parse_pages(f"{int(first)}-{int(last)}", page_count, what="page ranges"))
            else:
                groups.append(parse_pages(str(entry), page_count, what="page ranges"))
    else:
        for token in [part for part in re.split(r"[,;\n]+", str(raw or "")) if part.strip()]:
            groups.append(parse_pages(token.strip(), page_count, what="page ranges"))
    if not groups:
        raise EngineError("INVALID_OPTIONS", "Add at least one page range, for example 1-3.")
    return groups


def _label(pages: list[int]) -> str:
    if len(pages) == 1:
        return f"page-{pages[0] + 1}"
    if pages == list(range(pages[0], pages[-1] + 1)):
        return f"pages-{pages[0] + 1}-{pages[-1] + 1}"
    return f"pages-{pages[0] + 1}-and-more"


def split_pdf(job: Job) -> None:
    source = job.single_input()
    document = open_pdf(source)
    page_count = document.page_count
    options = job.options
    mode = opt_str(options, "mode", "ranges", ["ranges", "fixed", "each", "size", "bookmarks"])

    if mode == "ranges":
        groups = _range_groups(options, page_count)
        if opt_bool(options, "mergeRanges", False) and len(groups) > 1:
            groups = [[page for group in groups for page in group]]
    elif mode == "fixed":
        every = opt_int(options, "every", 1, 1, 100000)
        groups = [list(range(start, min(start + every, page_count))) for start in range(0, page_count, every)]
    elif mode == "each":
        groups = [[index] for index in range(page_count)]
    elif mode == "size":
        size_value = opt_float(options, "maxSize", 5, 0.01, 100000)
        unit = opt_str(options, "sizeUnit", "MB", ["KB", "MB"])
        limit = int(size_value * (1024 if unit == "KB" else 1024 * 1024))
        groups = _groups_by_size(job, document, limit)
    else:
        starts = sorted({entry[2] - 1 for entry in _read_toc(document) if entry[0] == 1 and 0 < entry[2] <= page_count})
        if not starts:
            raise EngineError("NOTHING_TO_DO", "This PDF has no bookmarks to split by. Choose another split mode.")
        if starts[0] != 0:
            starts.insert(0, 0)
        bounds = starts + [page_count]
        groups = [list(range(bounds[index], bounds[index + 1])) for index in range(len(starts))]

    if len(groups) > MAX_OUTPUT_FILES:
        raise EngineError("LIMIT_EXCEEDED", f"This would create {len(groups)} files. The limit is {MAX_OUTPUT_FILES} per task.")
    if len(groups) == 1 and len(groups[0]) == page_count and groups[0] == list(range(page_count)):
        raise EngineError("NOTHING_TO_DO", "These settings keep the whole document in one file, so there is nothing to split.")

    for position, pages in enumerate(groups):
        part = pymupdf.open()
        insert_page_list(part, document, pages)
        output = job.out_path(f"{source.stem}-{_label(pages)}.pdf")
        job.save_pdf(part, output, source)
        part.close()
        job.add_output(output, pages=len(pages))
        job.progress(0.7 + 0.28 * (position + 1) / len(groups), f"Created {position + 1} of {len(groups)} files")

    job.stats.update(sourcePages=page_count, files=len(groups))
    document.close()


# --------------------------------------------------------------------------- remove / extract / organize


def remove_pages(job: Job) -> None:
    source = job.single_input()
    document = open_pdf(source)
    page_count = document.page_count
    doomed = sorted(set(parse_pages(job.options.get("pages"), page_count, what="pages to remove")))
    if len(doomed) >= page_count:
        raise EngineError("INVALID_OPTIONS", "You selected every page. At least one page must remain in the document.")
    document.delete_pages(doomed)
    output = job.out_path(f"{source.stem}-pages-removed.pdf")
    job.progress(0.6, "Writing the new PDF")
    job.save_pdf(document, output, source)
    job.stats.update(sourcePages=page_count, removed=len(doomed), pages=document.page_count)
    document.close()
    job.add_output(output)


def extract_pages(job: Job) -> None:
    source = job.single_input()
    document = open_pdf(source)
    page_count = document.page_count
    wanted = parse_pages(job.options.get("pages"), page_count, what="pages to extract")
    separate = opt_bool(job.options, "separate", False)

    if separate:
        if len(wanted) > MAX_OUTPUT_FILES:
            raise EngineError("LIMIT_EXCEEDED", f"This would create {len(wanted)} files. The limit is {MAX_OUTPUT_FILES} per task.")
        for position, page_index in enumerate(wanted):
            part = pymupdf.open()
            part.insert_pdf(document, from_page=page_index, to_page=page_index)
            output = job.out_path(f"{source.stem}-page-{page_index + 1}.pdf")
            job.save_pdf(part, output, source)
            part.close()
            job.add_output(output, pages=1)
            job.progress(0.95 * (position + 1) / len(wanted), f"Extracted {position + 1} of {len(wanted)} pages")
    else:
        document.select(wanted)
        output = job.out_path(f"{source.stem}-extracted.pdf")
        job.progress(0.6, "Writing the new PDF")
        job.save_pdf(document, output, source)
        job.add_output(output, pages=len(wanted))
    job.stats.update(sourcePages=page_count, extracted=len(wanted))
    document.close()


def organize_pdf(job: Job) -> None:
    sources = job.main_inputs()
    if not sources:
        raise EngineError("INVALID_OPTIONS", "Add a PDF to organize.")
    entries = job.options.get("pages")
    if not isinstance(entries, list) or not entries:
        raise EngineError("INVALID_OPTIONS", "The page order is missing.")
    if len(entries) > 10000:
        raise EngineError("LIMIT_EXCEEDED", "A document can hold at most 10,000 pages in this tool.")

    documents: dict[int, pymupdf.Document] = {}

    def document_for(index: int) -> pymupdf.Document:
        if index < 0 or index >= len(sources):
            raise EngineError("INVALID_OPTIONS", "The page order refers to a file that was not uploaded.")
        if index not in documents:
            documents[index] = open_pdf(sources[index])
        return documents[index]

    plan: list[dict[str, Any]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise EngineError("INVALID_OPTIONS", "The page order is not valid.")
        rotation = int(entry.get("rotate") or 0) % 360
        if rotation % 90:
            raise EngineError("INVALID_OPTIONS", "Pages can only be rotated in steps of 90 degrees.")
        if entry.get("blank"):
            plan.append({"blank": True, "rotate": rotation, "width": entry.get("width"), "height": entry.get("height")})
            continue
        source_index = int(entry.get("source") or 0)
        document = document_for(source_index)
        page_number = int(entry.get("page") or 0)
        if page_number < 1 or page_number > document.page_count:
            raise EngineError("INVALID_OPTIONS", f"Page {page_number} does not exist in “{sources[source_index].name}”.")
        plan.append({"source": source_index, "page": page_number - 1, "rotate": rotation})

    only_first_source = all(not item.get("blank") and item["source"] == 0 for item in plan)
    if only_first_source:
        # Reordering inside one document keeps its bookmarks and links intact.
        result = document_for(0)
        result.select([item["page"] for item in plan])
    else:
        result = pymupdf.open()
        position = 0
        while position < len(plan):
            item = plan[position]
            if item.get("blank"):
                reference = result[-1].rect if result.page_count else pymupdf.paper_rect("a4")
                width = float(item.get("width") or reference.width)
                height = float(item.get("height") or reference.height)
                result.new_page(width=max(72.0, min(width, 14400.0)), height=max(72.0, min(height, 14400.0)))
                position += 1
                continue
            run = [item["page"]]
            cursor = position + 1
            while cursor < len(plan) and not plan[cursor].get("blank") and plan[cursor]["source"] == item["source"]:
                run.append(plan[cursor]["page"])
                cursor += 1
            insert_page_list(result, document_for(item["source"]), run)
            position = cursor
            job.progress(0.8 * position / len(plan), f"Arranged {position} of {len(plan)} pages")

    for index, item in enumerate(plan):
        if item["rotate"]:
            page = result[index]
            page.set_rotation((page.rotation + item["rotate"]) % 360)

    output = job.out_path(f"{sources[0].stem}-organized.pdf")
    job.progress(0.9, "Writing the new PDF")
    job.save_pdf(result, output, sources[0] if len(sources) == 1 else None)
    job.stats.update(pages=result.page_count, files=len(sources))
    job.add_output(output)
    for document in documents.values():
        if not document.is_closed:
            document.close()


# --------------------------------------------------------------------------- rotate


def rotate_pdf(job: Job) -> None:
    sources = job.main_inputs()
    options = job.options
    angle = opt_int(options, "angle", 90, -270, 270) % 360
    if angle % 90:
        raise EngineError("INVALID_OPTIONS", "Rotation must be 90, 180 or 270 degrees.")
    scope = opt_str(options, "scope", "all", ["all", "portrait", "landscape", "pages"])

    explicit: dict[tuple[int, int], int] = {}
    for entry in options.get("rotations") or []:
        if not isinstance(entry, dict):
            continue
        delta = int(entry.get("angle") or 0) % 360
        if delta % 90:
            raise EngineError("INVALID_OPTIONS", "Rotation must be in steps of 90 degrees.")
        explicit[(int(entry.get("file") or 0), int(entry.get("page") or 0))] = delta
    use_explicit = bool(options.get("rotations"))

    total_rotated = 0
    prepared: list[tuple[InputFile, pymupdf.Document, int]] = []
    for file_index, source in enumerate(sources):
        document = open_pdf(source)
        selected = set(parse_pages(options.get("pages"), document.page_count)) if scope == "pages" and not use_explicit else set()
        rotated = 0
        for page_index in range(document.page_count):
            page = document[page_index]
            if use_explicit:
                delta = explicit.get((file_index, page_index + 1), 0)
            else:
                is_portrait = page.rect.height >= page.rect.width
                in_scope = (
                    scope == "all"
                    or (scope == "portrait" and is_portrait)
                    or (scope == "landscape" and not is_portrait)
                    or (scope == "pages" and page_index in selected)
                )
                delta = angle if in_scope else 0
            if delta:
                page.set_rotation((page.rotation + delta) % 360)
                rotated += 1
        total_rotated += rotated
        prepared.append((source, document, rotated))
        job.progress(0.5 * (file_index + 1) / len(sources), f"Rotated {file_index + 1} of {len(sources)} files")

    if total_rotated == 0:
        raise EngineError("NOTHING_TO_DO", "No pages match these rotation settings, so nothing was changed.")

    for position, (source, document, rotated) in enumerate(prepared):
        output = job.out_path(f"{source.stem}-rotated.pdf")
        job.save_pdf(document, output, source)
        job.add_output(output, pages=document.page_count, rotated=rotated)
        document.close()
        job.progress(0.5 + 0.48 * (position + 1) / len(prepared), "Writing files")
    job.stats.update(rotatedPages=total_rotated, files=len(sources))


# --------------------------------------------------------------------------- page numbers


def add_page_numbers(job: Job) -> None:
    options = job.options
    position = opt_str(options, "position", "bottom-center", [name for name in GRID_POSITIONS if not name.startswith("middle")])
    margin = opt_float(options, "margin", 28, 0, 400)
    first_number = opt_int(options, "firstNumber", 1, -1_000_000, 1_000_000)
    template = opt_str(options, "template", "{n}", max_length=200).strip() or "{n}"
    size = opt_float(options, "fontSize", 11, 4, 120)
    family = opt_str(options, "font", "sans", ["sans", "serif", "mono"])
    bold = opt_bool(options, "bold", False)
    italic = opt_bool(options, "italic", False)
    color = parse_color(options.get("color"), (0.0, 0.0, 0.0)) or (0.0, 0.0, 0.0)
    opacity = opt_float(options, "opacity", 1.0, 0.05, 1.0)
    facing = opt_bool(options, "facingPages", False)
    cover = opt_bool(options, "coverPage", False)
    if "{n}" not in template and "{p}" not in template:
        job.note("The text has no {n} placeholder, so every page shows the same text.")

    fonts = font_candidates(family, bold, italic)
    vertical, horizontal = position.split("-")
    sources = job.main_inputs()
    for file_position, source in enumerate(sources):
        document = open_pdf(source)
        page_count = document.page_count
        targets = [index for index in page_window(options, page_count) if not (cover and index == 0)]
        if not targets:
            raise EngineError("INVALID_OPTIONS", f"“{source.name}” has no pages left to number with these settings.")
        for sequence, page_index in enumerate(targets):
            page = document[page_index]
            make_upright(page)
            text = (
                template.replace("{n}", str(first_number + sequence))
                .replace("{p}", str(page_count))
                .replace("{r}", str(len(targets)))
            )
            side = horizontal
            if facing and side != "center" and page_index % 2 == 1:
                side = "left" if side == "right" else "right"
            width = text_width(text, fonts, size)
            box = page.rect
            if side == "left":
                x = margin
            elif side == "right":
                x = box.width - margin - width
            else:
                x = (box.width - width) / 2
            y = margin + size * 0.8 if vertical == "top" else box.height - margin - size * 0.2
            draw_text_line(page, text, (box.x0 + x, box.y0 + y), fonts, size, color=color, opacity=opacity)
            if sequence % 25 == 0:
                job.progress(
                    (file_position + 0.9 * (sequence + 1) / len(targets)) / len(sources),
                    f"Numbering page {sequence + 1} of {len(targets)}",
                )
        output = job.out_path(f"{source.stem}-numbered.pdf")
        job.save_pdf(document, output, source)
        job.add_output(output, pages=page_count, numbered=len(targets))
        document.close()
    job.stats.update(files=len(sources))


# --------------------------------------------------------------------------- watermark


def _anchor(position: str, page: pymupdf.Rect, width: float, height: float, margin: float) -> tuple[float, float]:
    vertical, horizontal = position.split("-")
    if horizontal == "left":
        x = margin + width / 2
    elif horizontal == "right":
        x = page.width - margin - width / 2
    else:
        x = page.width / 2
    if vertical == "top":
        y = margin + height / 2
    elif vertical == "bottom":
        y = page.height - margin - height / 2
    else:
        y = page.height / 2
    return page.x0 + x, page.y0 + y


def _mosaic_anchors(page: pymupdf.Rect) -> list[tuple[float, float]]:
    columns = 3
    rows = 4 if page.height >= page.width else 3
    return [
        (page.x0 + page.width * (column + 0.5) / columns, page.y0 + page.height * (row + 0.5) / rows)
        for row in range(rows)
        for column in range(columns)
    ]


def _prepare_watermark_image(asset: InputFile, opacity: float, rotation: float) -> tuple[bytes, float]:
    try:
        image = Image.open(asset.path)
        image.load()
    except Exception:
        raise EngineError("UNSUPPORTED_FILE", f"“{asset.name}” is not an image that can be used as a watermark.") from None
    image = image.convert("RGBA")
    if max(image.size) > 3000:
        image.thumbnail((3000, 3000), Image.LANCZOS)
    if opacity < 1.0:
        alpha = image.getchannel("A").point(lambda value: int(value * opacity))
        image.putalpha(alpha)
    if rotation % 360:
        image = image.rotate(rotation, expand=True, resample=Image.BICUBIC)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue(), image.height / image.width


def add_watermark(job: Job) -> None:
    options = job.options
    kind = opt_str(options, "type", "text", ["text", "image"])
    position = opt_str(options, "position", "middle-center", GRID_POSITIONS + ["mosaic"])
    rotation = opt_float(options, "rotation", 0, -360, 360)
    opacity = opt_float(options, "opacity", 0.3, 0.02, 1.0)
    overlay = opt_str(options, "layer", "over", ["over", "under"]) == "over"
    margin = opt_float(options, "margin", 24, 0, 400)

    text = ""
    fonts: list[pymupdf.Font] = []
    size = 0.0
    color = (0.0, 0.0, 0.0)
    image_bytes = b""
    image_ratio = 1.0
    scale = 0.0
    if kind == "text":
        text = opt_str(options, "text", "", max_length=200).strip()
        if not text:
            raise EngineError("INVALID_OPTIONS", "Type the watermark text.")
        text = " ".join(text.splitlines())
        size = opt_float(options, "fontSize", 48, 4, 400)
        color = parse_color(options.get("color"), (0.5, 0.5, 0.5)) or (0.5, 0.5, 0.5)
        fonts = font_candidates(opt_str(options, "font", "sans", ["sans", "serif", "mono"]), opt_bool(options, "bold", False), opt_bool(options, "italic", False))
    else:
        asset = job.asset("watermark")
        if asset is None:
            raise EngineError("INVALID_OPTIONS", "Choose an image to use as the watermark.")
        scale = opt_float(options, "scale", 40, 2, 100) / 100.0
        image_bytes, image_ratio = _prepare_watermark_image(asset, opacity, rotation)

    radians = math.radians(rotation)
    sources = job.main_inputs()
    for file_position, source in enumerate(sources):
        document = open_pdf(source)
        targets = list(page_window(options, document.page_count))
        image_xref = 0
        for sequence, page_index in enumerate(targets):
            page = document[page_index]
            make_upright(page)
            box = page.rect
            if kind == "text":
                width = text_width(text, fonts, size)
                bound_width = abs(width * math.cos(radians)) + abs(size * math.sin(radians))
                bound_height = abs(width * math.sin(radians)) + abs(size * math.cos(radians))
                anchors = _mosaic_anchors(box) if position == "mosaic" else [_anchor(position, box, bound_width, bound_height, margin)]
                for center_x, center_y in anchors:
                    origin = (center_x - width / 2, center_y + size * 0.35)
                    morph = (pymupdf.Point(center_x, center_y), pymupdf.Matrix(rotation)) if rotation % 360 else None
                    draw_text_line(page, text, origin, fonts, size, color=color, opacity=opacity, overlay=overlay, morph=morph)
            else:
                width = box.width * scale * (0.6 if position == "mosaic" else 1.0)
                height = width * image_ratio
                anchors = _mosaic_anchors(box) if position == "mosaic" else [_anchor(position, box, width, height, margin)]
                for center_x, center_y in anchors:
                    target = pymupdf.Rect(center_x - width / 2, center_y - height / 2, center_x + width / 2, center_y + height / 2)
                    if image_xref:
                        page.insert_image(target, xref=image_xref, overlay=overlay)
                    else:
                        image_xref = page.insert_image(target, stream=image_bytes, overlay=overlay)
            if sequence % 20 == 0:
                job.progress(
                    (file_position + 0.9 * (sequence + 1) / len(targets)) / len(sources),
                    f"Stamping page {sequence + 1} of {len(targets)}",
                )
        output = job.out_path(f"{source.stem}-watermarked.pdf")
        job.save_pdf(document, output, source)
        job.add_output(output, pages=document.page_count, stamped=len(targets))
        document.close()
    job.stats.update(files=len(sources))


# --------------------------------------------------------------------------- crop


def visual_to_cropbox(page: pymupdf.Page, visual: pymupdf.Rect) -> pymupdf.Rect:
    """Convert a rectangle in on-screen page coordinates into an absolute CropBox value."""
    unrotated = visual * page.derotation_matrix
    unrotated.normalize()
    offset = page.cropbox
    absolute = pymupdf.Rect(unrotated.x0 + offset.x0, unrotated.y0 + offset.y0, unrotated.x1 + offset.x0, unrotated.y1 + offset.y0)
    absolute &= page.mediabox
    return absolute


def _content_bounds(page: pymupdf.Page) -> pymupdf.Rect | None:
    """Bounding box of everything that is not white, in on-screen page coordinates."""
    zoom = 1.0
    longest = max(page.rect.width, page.rect.height)
    if longest > 1600:
        zoom = 1600 / longest
    pixmap = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY, alpha=False)
    image = Image.frombytes("L", (pixmap.width, pixmap.height), pixmap.samples)
    difference = ImageChops.difference(image, Image.new("L", image.size, 255)).point(lambda value: 255 if value > 12 else 0)
    bounds = difference.getbbox()
    if not bounds:
        return None
    return pymupdf.Rect(bounds[0] / zoom, bounds[1] / zoom, bounds[2] / zoom, bounds[3] / zoom)


def crop_pdf(job: Job) -> None:
    source = job.single_input()
    options = job.options
    document = open_pdf(source)
    page_count = document.page_count
    mode = opt_str(options, "mode", "box", ["box", "margins", "auto"])
    scope = opt_str(options, "scope", "all", ["all", "current", "pages"])
    if scope == "current":
        current = opt_int(options, "currentPage", 1, 1, page_count)
        targets = [current - 1]
    elif scope == "pages":
        targets = sorted(set(parse_pages(options.get("pages"), page_count)))
    else:
        targets = list(range(page_count))

    box = options.get("box") if isinstance(options.get("box"), dict) else {}
    unit = opt_str(options, "unit", "mm", ["mm", "pt", "in", "cm"])
    padding = to_points(opt_float(options, "padding", 3, 0, 500), unit)
    cropped = 0
    for sequence, page_index in enumerate(targets):
        page = document[page_index]
        visible = page.rect
        if mode == "box":
            x = opt_float(box, "x", 0, 0, 1)
            y = opt_float(box, "y", 0, 0, 1)
            width = opt_float(box, "w", 1, 0, 1)
            height = opt_float(box, "h", 1, 0, 1)
            keep = pymupdf.Rect(visible.width * x, visible.height * y, visible.width * min(1.0, x + width), visible.height * min(1.0, y + height))
        elif mode == "margins":
            keep = pymupdf.Rect(
                to_points(opt_float(options, "left", 0, 0, 5000), unit),
                to_points(opt_float(options, "top", 0, 0, 5000), unit),
                visible.width - to_points(opt_float(options, "right", 0, 0, 5000), unit),
                visible.height - to_points(opt_float(options, "bottom", 0, 0, 5000), unit),
            )
        else:
            content = _content_bounds(page)
            if content is None:
                continue  # blank page: leave it alone
            keep = pymupdf.Rect(content.x0 - padding, content.y0 - padding, content.x1 + padding, content.y1 + padding)
            keep &= pymupdf.Rect(0, 0, visible.width, visible.height)
        if keep.is_empty or keep.width < 8 or keep.height < 8:
            raise EngineError("INVALID_OPTIONS", f"The crop area on page {page_index + 1} is too small. Leave at least a few millimetres of page.")
        if abs(keep.width - visible.width) < 0.5 and abs(keep.height - visible.height) < 0.5:
            continue
        page.set_cropbox(visual_to_cropbox(page, keep))
        cropped += 1
        if sequence % 20 == 0:
            job.progress(0.85 * (sequence + 1) / len(targets), f"Cropping page {sequence + 1} of {len(targets)}")

    if cropped == 0:
        raise EngineError("NOTHING_TO_DO", "The crop area covers the whole page, so there is nothing to crop.")
    output = job.out_path(f"{source.stem}-cropped.pdf")
    job.save_pdf(document, output, source)
    job.stats.update(pages=page_count, cropped=cropped)
    document.close()
    job.add_output(output)


# --------------------------------------------------------------------------- repair


def _clean_message(text: str, source: InputFile) -> str:
    return text.replace(str(source.path), source.name).replace(source.path.name, source.name).strip()


def _recovered_pages(path: Path) -> tuple[int, int]:
    """(pages, pages with content) of a candidate result, or (0, 0) unless it is a strictly valid PDF.

    A repaired file only counts when qpdf reads it without any warning and MuPDF opens it
    without having to repair it again.
    """
    try:
        with pikepdf.open(path) as strict:
            total = len(strict.pages)
            if total == 0 or strict.get_warnings():
                return 0, 0
    except Exception:
        return 0, 0
    try:
        document = pymupdf.open(str(path), filetype="pdf")
    except Exception:
        return 0, 0
    try:
        if document.is_repaired or document.needs_pass:
            return 0, 0
        with_content = 0
        for index in range(document.page_count):
            try:
                if document.load_page(index).get_bboxlog():
                    with_content += 1
            except Exception:
                return 0, 0
        return document.page_count, with_content
    finally:
        document.close()


def repair_pdf(job: Job) -> None:
    source = job.single_input()
    output = job.out_path(f"{source.stem}-repaired.pdf")
    messages: list[str] = []
    method = ""
    pages = 0
    with_content = 0

    with open(source.path, "rb") as handle:
        head = handle.read(2048)
    is_pdf_like = b"%PDF-" in head
    if not is_pdf_like:
        messages.append("The file does not start with a PDF header.")

    def accept(candidate_method: str) -> bool:
        nonlocal pages, with_content, method
        found, content = _recovered_pages(output)
        if found and content:
            pages, with_content, method = found, content, candidate_method
            return True
        output.unlink(missing_ok=True)
        return False

    job.progress(0.1, "Rebuilding the document structure")
    try:
        with pikepdf.open(source.path, password=source.password or "", attempt_recovery=True) as pdf:
            if len(pdf.pages) == 0:
                raise ValueError("no pages")
            for warning in list(pdf.get_warnings())[:12]:
                messages.append(_clean_message(str(warning), source))
            declared = 0
            try:
                declared = int(pdf.Root.Pages.Count)
            except Exception:
                declared = 0
            pdf.save(output, object_stream_mode=pikepdf.ObjectStreamMode.generate, compress_streams=True)
            if not accept("qpdf"):
                # The page tree itself is damaged: move every page that survived into a fresh document.
                rebuilt = pikepdf.new()
                for page in pdf.pages:
                    try:
                        rebuilt.pages.append(page)
                    except Exception:
                        continue
                if len(rebuilt.pages):
                    rebuilt.save(output, object_stream_mode=pikepdf.ObjectStreamMode.generate, compress_streams=True)
                    accept("qpdf")
                rebuilt.close()
            if pages and declared > pages:
                messages.append(f"{declared - pages} of {declared} pages could not be recovered.")
    except pikepdf.PasswordError:
        code = "WRONG_PASSWORD" if source.password else "PASSWORD_REQUIRED"
        text = "The password is not correct." if source.password else "This PDF is password protected. Enter its password to repair it."
        raise EngineError(code, text, file=source.name, index=source.index) from None
    except Exception as error:
        messages.append(_clean_message(f"Structural rebuild failed: {error}", source)[:300])

    if pages == 0:
        job.progress(0.45, "Recovering pages")
        staged = job.scratch("repair") / "recovered.pdf"
        try:
            document = pymupdf.open(str(source.path), filetype="pdf")
            if document.needs_pass and not (source.password and document.authenticate(source.password)):
                raise EngineError("PASSWORD_REQUIRED", "This PDF is password protected. Enter its password to repair it.", file=source.name, index=source.index)
            if document.page_count == 0:
                raise ValueError("no pages")
            # Keep only the pages that can still be loaded.
            loadable = []
            for index in range(document.page_count):
                try:
                    document.load_page(index).bound()
                    loadable.append(index)
                except Exception:
                    continue
            if not loadable:
                raise ValueError("no loadable pages")
            if len(loadable) < document.page_count:
                messages.append(f"{document.page_count - len(loadable)} page(s) were too damaged to recover.")
                document.select(loadable)
            document.save(str(staged), garbage=4, clean=True, deflate=True, encryption=pymupdf.PDF_ENCRYPT_NONE)
            document.close()
            # Normalise MuPDF's rescue copy through qpdf so the result is strictly valid.
            with pikepdf.open(staged) as pdf:
                pdf.save(output, object_stream_mode=pikepdf.ObjectStreamMode.generate, compress_streams=True)
            accept("mupdf")
        except EngineError:
            raise
        except Exception as error:
            messages.append(f"Page recovery failed: {str(error)[:200]}")

    ghostscript = find_program(job, "ghostscript")
    if pages == 0 and ghostscript and is_pdf_like:
        # Only files with a PDF header are handed to Ghostscript, which would otherwise treat them as PostScript.
        job.progress(0.7, "Re-distilling the document")
        arguments = [ghostscript, "-dBATCH", "-dNOPAUSE", "-dQUIET", "-dSAFER", "-sDEVICE=pdfwrite", f"-sOutputFile={output}"]
        if source.password:
            arguments.append(f"-sPDFPassword={source.password}")
        arguments.append(str(source.path))
        try:
            run_program(arguments, timeout=240)
            accept("ghostscript")
        except EngineError:
            output.unlink(missing_ok=True)

    if pages == 0:
        raise EngineError(
            "UNRECOVERABLE",
            "This file could not be repaired. No readable pages were found in it - it may not be a PDF, or too much of it is missing.",
            file=source.name,
        )

    damaged = bool(messages)
    job.stats.update(pages=pages, pagesWithContent=with_content, method=method, damageFound=damaged, messages=messages[:12])
    if damaged:
        job.note(f"Damage was found and repaired. {plural(pages, 'page')} recovered.")
    else:
        job.note(f"No structural damage was detected. The file was rebuilt cleanly with {plural(pages, 'page')}.")
    protection = read_protection(source)
    if protection is not None:
        apply_protection(output, protection)
        job.note("The repaired file keeps the password protection of the original.")
    job.add_output(output, pages=pages)
