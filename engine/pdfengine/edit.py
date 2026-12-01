"""Edit tools: place text, images, shapes, drawings, highlights and annotations; fill forms.

Element geometry arrives in normalized page coordinates (0..1 of the page as the
user sees it, origin top-left). Sizes such as ``fontSize`` and ``strokeWidth``
are PDF points.
"""

from __future__ import annotations

import base64
import hashlib
import io
import math
import re
from typing import Any, Iterable

import pymupdf
from PIL import Image

from .core import (
    SEARCH_FLAGS,
    EngineError,
    Job,
    draw_text_line,
    font_candidates,
    make_upright,
    open_pdf,
    opt_bool,
    opt_str,
    parse_color,
    plural,
    text_width,
)

MAX_ELEMENTS = 3000
MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024
TEXT_METRICS = {"sans": (0.905, 0.212), "serif": (0.891, 0.216), "mono": (0.833, 0.300)}
REMOVAL_TYPES = {"erase", "redact"}
MARKUP_TYPES = {"highlight", "underline", "strikeout"}

TOOL_ELEMENT_TYPES: dict[str, set[str]] = {
    "edit-pdf": {"text", "image", "rect", "ellipse", "line", "arrow", "ink", "highlight", "underline", "strikeout", "note", "erase"},
    "add-text": {"text"},
    "add-images": {"image"},
    "add-shapes": {"rect", "ellipse", "line", "arrow"},
    "add-signatures": {"image", "text"},
    "highlight-text": {"highlight", "underline", "strikeout"},
    "draw-on-pdf": {"ink"},
    "add-annotations": {"note", "comment", "highlight", "underline", "strikeout", "rect", "ellipse", "line", "arrow", "ink"},
    "sign-pdf": {"image", "text"},
    "redact-pdf": {"redact"},
}


def _number(element: dict, key: str, default: float, minimum: float, maximum: float) -> float:
    value = element.get(key, default)
    try:
        number = float(default if value is None or value == "" else value)
    except (TypeError, ValueError):
        raise EngineError("INVALID_OPTIONS", f"An element has an invalid “{key}” value.") from None
    if number != number:
        raise EngineError("INVALID_OPTIONS", f"An element has an invalid “{key}” value.")
    return max(minimum, min(maximum, number))


def element_rect(page: pymupdf.Page, element: dict) -> pymupdf.Rect:
    width, height = page.rect.width, page.rect.height
    x = _number(element, "x", 0, -0.5, 1.5)
    y = _number(element, "y", 0, -0.5, 1.5)
    w = _number(element, "w", 0, 0, 2)
    h = _number(element, "h", 0, 0, 2)
    return pymupdf.Rect(page.rect.x0 + x * width, page.rect.y0 + y * height, page.rect.x0 + (x + w) * width, page.rect.y0 + (y + h) * height)


def _point(page: pymupdf.Page, x: Any, y: Any) -> pymupdf.Point:
    try:
        return pymupdf.Point(page.rect.x0 + float(x) * page.rect.width, page.rect.y0 + float(y) * page.rect.height)
    except (TypeError, ValueError):
        raise EngineError("INVALID_OPTIONS", "A drawing contains an invalid point.") from None


def group_by_page(elements: Any, page_count: int, allowed: set[str]) -> dict[int, list[dict]]:
    if not isinstance(elements, list):
        raise EngineError("INVALID_OPTIONS", "The list of elements is not valid.")
    if len(elements) > MAX_ELEMENTS:
        raise EngineError("LIMIT_EXCEEDED", f"A document can hold at most {MAX_ELEMENTS} added elements per task.")
    grouped: dict[int, list[dict]] = {}
    for element in elements:
        if not isinstance(element, dict):
            raise EngineError("INVALID_OPTIONS", "The list of elements is not valid.")
        kind = element.get("type")
        if kind not in allowed:
            raise EngineError("INVALID_OPTIONS", f"“{kind}” elements are not supported by this tool.")
        try:
            page_number = int(element.get("page", 0))
        except (TypeError, ValueError):
            page_number = 0
        if page_number < 1 or page_number > page_count:
            raise EngineError("INVALID_OPTIONS", f"An element refers to page {page_number}, which does not exist.")
        grouped.setdefault(page_number - 1, []).append(element)
    return grouped


# --------------------------------------------------------------------------- images


class ImageStore:
    """Decodes element images once and reuses the embedded object across pages."""

    def __init__(self, job: Job) -> None:
        self.job = job
        self._streams: dict[str, bytes] = {}
        self._xrefs: dict[str, int] = {}

    def _load(self, element: dict) -> tuple[str, bytes]:
        opacity = _number(element, "opacity", 1, 0.05, 1)
        if element.get("asset"):
            asset = self.job.asset(str(element["asset"]))
            if asset is None:
                raise EngineError("INVALID_OPTIONS", "An image element refers to a file that was not uploaded.")
            raw = asset.path.read_bytes()
            label = asset.name
        else:
            data_url = str(element.get("dataUrl") or "")
            match = re.match(r"^data:image/(png|jpeg|jpg|webp|gif);base64,(.+)$", data_url, flags=re.S)
            if not match:
                raise EngineError("INVALID_OPTIONS", "An image element has no image data.")
            if len(match.group(2)) > MAX_INLINE_IMAGE_BYTES * 4 // 3 + 16:
                raise EngineError("LIMIT_EXCEEDED", "An inline image is too large. Upload it as a file instead.")
            try:
                raw = base64.b64decode(match.group(2), validate=False)
            except Exception:
                raise EngineError("INVALID_OPTIONS", "An image element contains invalid image data.") from None
            label = "image"
        key = hashlib.sha1(raw).hexdigest() + f":{opacity:.2f}"
        if key in self._streams:
            return key, self._streams[key]
        try:
            with Image.open(io.BytesIO(raw)) as probe:
                probe.verify()
            image = Image.open(io.BytesIO(raw))
            image.load()
        except Exception:
            raise EngineError("UNSUPPORTED_FILE", f"“{label}” is not a readable image.") from None
        image_format = (image.format or "").upper()
        needs_reencode = opacity < 1 or image_format not in {"PNG", "JPEG"} or image.mode in {"I;16", "I", "F", "CMYK"}
        if needs_reencode:
            image = image.convert("RGBA")
            if opacity < 1:
                image.putalpha(image.getchannel("A").point(lambda value: int(value * opacity)))
            buffer = io.BytesIO()
            image.save(buffer, format="PNG")
            raw = buffer.getvalue()
        self._streams[key] = raw
        return key, raw

    def insert(self, page: pymupdf.Page, element: dict) -> None:
        box = element_rect(page, element)
        if box.is_empty or box.width < 1 or box.height < 1:
            return
        key, stream = self._load(element)
        if key in self._xrefs:
            page.insert_image(box, xref=self._xrefs[key], keep_proportion=False)
        else:
            self._xrefs[key] = page.insert_image(box, stream=stream, keep_proportion=False)


# --------------------------------------------------------------------------- drawing primitives


def _text_lines(element: dict) -> list[str]:
    text = str(element.get("text") or "")
    if len(text) > 20000:
        raise EngineError("LIMIT_EXCEEDED", "A text box is too long.")
    return text.replace("\r\n", "\n").replace("\r", "\n").split("\n")


def draw_text(page: pymupdf.Page, element: dict) -> bool:
    lines = _text_lines(element)
    if not any(line.strip() for line in lines):
        return False
    family = element.get("fontFamily") if element.get("fontFamily") in TEXT_METRICS else "sans"
    size = _number(element, "fontSize", 14, 2, 600)
    line_height = _number(element, "lineHeight", 1.2, 0.8, 3)
    opacity = _number(element, "opacity", 1, 0.05, 1)
    color = parse_color(element.get("color"), (0.0, 0.0, 0.0)) or (0.0, 0.0, 0.0)
    fonts = font_candidates(family, bool(element.get("bold")), bool(element.get("italic")))
    align = element.get("align") if element.get("align") in {"left", "center", "right"} else "left"
    origin = _point(page, element.get("x", 0), element.get("y", 0))
    widths = [text_width(line, fonts, size) for line in lines]
    block_width = max(widths + [_number(element, "w", 0, 0, 2) * page.rect.width if align != "left" else 0.0])

    background = parse_color(element.get("background"), None)
    if background is not None:
        padding = size * 0.15
        page.draw_rect(
            pymupdf.Rect(origin.x - padding, origin.y - padding, origin.x + max(widths) + padding, origin.y + len(lines) * size * line_height + padding),
            color=None,
            fill=background,
        )
    ascent, descent = TEXT_METRICS[family]
    first_baseline = ((line_height - (ascent + descent)) / 2 + ascent) * size
    for index, line in enumerate(lines):
        if not line.strip():
            continue
        shift = 0.0
        if align == "center":
            shift = (block_width - widths[index]) / 2
        elif align == "right":
            shift = block_width - widths[index]
        draw_text_line(
            page,
            line,
            (origin.x + shift, origin.y + first_baseline + index * size * line_height),
            fonts,
            size,
            color=color,
            opacity=opacity,
        )
    return True


def _stroke_options(element: dict, default_width: float = 2.0) -> dict[str, Any]:
    opacity = _number(element, "opacity", 1, 0.05, 1)
    return {
        "color": parse_color(element.get("stroke", element.get("color")), (0.0, 0.0, 0.0)),
        "width": _number(element, "strokeWidth", default_width, 0.1, 80),
        "stroke_opacity": opacity,
        "fill_opacity": opacity,
        "lineCap": 1,
        "lineJoin": 1,
    }


def draw_box(page: pymupdf.Page, element: dict) -> bool:
    box = element_rect(page, element)
    if box.is_empty:
        return False
    options = _stroke_options(element)
    fill = parse_color(element.get("fill"), None)
    if options["color"] is None and fill is None:
        return False
    shape = page.new_shape()
    if element["type"] == "ellipse":
        shape.draw_oval(box)
    else:
        shape.draw_rect(box)
    shape.finish(fill=fill, **options)
    shape.commit(overlay=True)
    return True


def _segment(page: pymupdf.Page, element: dict) -> tuple[pymupdf.Point, pymupdf.Point]:
    return _point(page, element.get("x1", 0), element.get("y1", 0)), _point(page, element.get("x2", 0), element.get("y2", 0))


def draw_segment(page: pymupdf.Page, element: dict) -> bool:
    start, end = _segment(page, element)
    length = math.hypot(end.x - start.x, end.y - start.y)
    if length < 0.5:
        return False
    options = _stroke_options(element)
    if options["color"] is None:
        options["color"] = (0.0, 0.0, 0.0)
    shape = page.new_shape()
    if element["type"] == "arrow":
        head = min(length * 0.6, max(8.0, options["width"] * 4.5))
        unit_x, unit_y = (end.x - start.x) / length, (end.y - start.y) / length
        base = pymupdf.Point(end.x - unit_x * head, end.y - unit_y * head)
        half = head * 0.42
        left = pymupdf.Point(base.x - unit_y * half, base.y + unit_x * half)
        right = pymupdf.Point(base.x + unit_y * half, base.y - unit_x * half)
        shape.draw_line(start, base)
        shape.finish(**options)
        shape.draw_polyline([end, left, right, end])
        shape.finish(color=None, fill=options["color"], fill_opacity=options["fill_opacity"], closePath=True)
    else:
        shape.draw_line(start, end)
        shape.finish(**options)
    shape.commit(overlay=True)
    return True


def _strokes(page: pymupdf.Page, element: dict) -> list[list[pymupdf.Point]]:
    strokes: list[list[pymupdf.Point]] = []
    total = 0
    for stroke in element.get("strokes") or []:
        if not isinstance(stroke, list):
            continue
        points = [_point(page, pair[0], pair[1]) for pair in stroke if isinstance(pair, (list, tuple)) and len(pair) >= 2]
        total += len(points)
        if total > 200000:
            raise EngineError("LIMIT_EXCEEDED", "A drawing has too many points.")
        if points:
            strokes.append(points)
    return strokes


def draw_ink(page: pymupdf.Page, element: dict) -> bool:
    strokes = _strokes(page, element)
    if not strokes:
        return False
    options = _stroke_options(element, default_width=2.5)
    if options["color"] is None:
        options["color"] = (0.0, 0.0, 0.0)
    shape = page.new_shape()
    for points in strokes:
        if len(points) == 1:
            radius = options["width"] / 2
            shape.draw_circle(points[0], radius)
            shape.finish(color=None, fill=options["color"], fill_opacity=options["fill_opacity"])
        else:
            shape.draw_polyline(points)
            shape.finish(closePath=False, **options)
    shape.commit(overlay=True)
    return True


# --------------------------------------------------------------------------- annotations


def _finish_annotation(annotation: pymupdf.Annot, element: dict, *, stroke: Any = None, fill: Any = None, author: str = "") -> None:
    colors: dict[str, Any] = {}
    if stroke is not None:
        colors["stroke"] = stroke
    if fill is not None:
        colors["fill"] = fill
    if colors:
        annotation.set_colors(**colors)
    opacity = _number(element, "opacity", 1, 0.05, 1)
    if opacity < 1:
        annotation.set_opacity(opacity)
    info: dict[str, str] = {}
    if author:
        info["title"] = author[:80]
    if element.get("text") and annotation.type[0] not in (pymupdf.PDF_ANNOT_FREE_TEXT,):
        info["content"] = str(element.get("text"))[:5000]
    if info:
        annotation.set_info(**info)
    annotation.update()


def text_quads(page: pymupdf.Page, box: pymupdf.Rect) -> list[pymupdf.Quad]:
    """Quads of the text lines inside ``box`` so markup hugs the text; the box itself if none."""
    lines: dict[tuple[int, int], pymupdf.Rect] = {}
    for word in page.get_text("words", clip=box):
        key = (word[5], word[6])
        rect = pymupdf.Rect(word[:4])
        lines[key] = (lines[key] | rect) if key in lines else rect
    if not lines:
        return [box.quad]
    return [rect.quad for rect in lines.values()]


def add_markup(page: pymupdf.Page, element: dict, author: str) -> bool:
    box = element_rect(page, element)
    if box.is_empty:
        return False
    quads = text_quads(page, box)
    kind = element["type"]
    defaults = {"highlight": (1.0, 0.92, 0.23), "underline": (0.1, 0.45, 0.9), "strikeout": (0.9, 0.15, 0.15)}
    color = parse_color(element.get("color"), defaults[kind]) or defaults[kind]
    if kind == "highlight":
        annotation = page.add_highlight_annot(quads=quads)
    elif kind == "underline":
        annotation = page.add_underline_annot(quads=quads)
    else:
        annotation = page.add_strikeout_annot(quads=quads)
    _finish_annotation(annotation, element, stroke=color, author=author)
    return True


def add_note(page: pymupdf.Page, element: dict, author: str) -> bool:
    text = str(element.get("text") or "").strip()
    if not text:
        return False
    annotation = page.add_text_annot(_point(page, element.get("x", 0), element.get("y", 0)), text[:5000], icon="Note")
    _finish_annotation(annotation, {**element, "text": ""}, stroke=parse_color(element.get("color"), (1.0, 0.82, 0.2)), author=author)
    return True


def add_comment(page: pymupdf.Page, element: dict, author: str) -> bool:
    text = str(element.get("text") or "").strip()
    box = element_rect(page, element)
    if not text or box.is_empty:
        return False
    annotation = page.add_freetext_annot(
        box,
        text[:5000],
        fontsize=_number(element, "fontSize", 11, 4, 72),
        fontname="helv",
        text_color=parse_color(element.get("color"), (0.1, 0.1, 0.1)),
        fill_color=parse_color(element.get("fill"), (1.0, 0.97, 0.75)),
        border_width=0,
    )
    _finish_annotation(annotation, {**element, "text": ""}, author=author)
    return True


def add_shape_annotation(page: pymupdf.Page, element: dict, author: str) -> bool:
    kind = element["type"]
    stroke = parse_color(element.get("stroke", element.get("color")), (0.9, 0.15, 0.15)) or (0.9, 0.15, 0.15)
    width = _number(element, "strokeWidth", 2, 0.1, 40)
    if kind in {"rect", "ellipse"}:
        box = element_rect(page, element)
        if box.is_empty:
            return False
        annotation = page.add_rect_annot(box) if kind == "rect" else page.add_circle_annot(box)
        annotation.set_border(width=width)
        _finish_annotation(annotation, element, stroke=stroke, fill=parse_color(element.get("fill"), None), author=author)
    elif kind in {"line", "arrow"}:
        start, end = _segment(page, element)
        if math.hypot(end.x - start.x, end.y - start.y) < 0.5:
            return False
        annotation = page.add_line_annot(start, end)
        annotation.set_border(width=width)
        if kind == "arrow":
            annotation.set_line_ends(pymupdf.PDF_ANNOT_LE_NONE, pymupdf.PDF_ANNOT_LE_CLOSED_ARROW)
            _finish_annotation(annotation, element, stroke=stroke, fill=stroke, author=author)
        else:
            _finish_annotation(annotation, element, stroke=stroke, author=author)
    else:
        strokes = _strokes(page, element)
        if not strokes:
            return False
        annotation = page.add_ink_annot([[(point.x, point.y) for point in points] for points in strokes])
        annotation.set_border(width=_number(element, "strokeWidth", 2.5, 0.1, 40))
        _finish_annotation(annotation, element, stroke=stroke, author=author)
    return True


# --------------------------------------------------------------------------- applying elements


def apply_removals(page: pymupdf.Page, rectangles: Iterable[tuple[pymupdf.Rect, Any]], *, strict_graphics: bool = False) -> int:
    """Permanently delete page content under the rectangles (text, image pixels, covered line art)."""
    count = 0
    targets: list[pymupdf.Rect] = []
    for rect, fill in rectangles:
        if rect.is_empty or rect.width < 0.5 or rect.height < 0.5:
            continue
        page.add_redact_annot(rect, fill=fill if fill is not None else False, cross_out=False)
        targets.append(rect)
        count += 1
    if not count:
        return 0
    # Comments and links sitting on a removed area could still leak its content.
    for annotation in list(page.annots() or []):
        if annotation.type[0] != pymupdf.PDF_ANNOT_REDACT and any(annotation.rect.intersects(rect) for rect in targets):
            page.delete_annot(annotation)
    for link in page.get_links():
        if any(pymupdf.Rect(link["from"]).intersects(rect) for rect in targets):
            page.delete_link(link)
    page.apply_redactions(
        images=pymupdf.PDF_REDACT_IMAGE_PIXELS,
        graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED if strict_graphics else pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
        text=pymupdf.PDF_REDACT_TEXT_REMOVE,
    )
    return count


def apply_elements(job: Job, document: pymupdf.Document, elements: Any, allowed: set[str], *, as_annotations: bool = False, progress_end: float = 0.8) -> dict[str, int]:
    grouped = group_by_page(elements, document.page_count, allowed)
    counts: dict[str, int] = {}
    images = ImageStore(job)
    author = opt_str(job.options, "author", "", max_length=80).strip()
    done = 0
    total = sum(len(items) for items in grouped.values()) or 1

    for page_index in sorted(grouped):
        page = document[page_index]
        make_upright(page)
        items = grouped[page_index]

        removals = [item for item in items if item["type"] in REMOVAL_TYPES]
        if removals:
            rectangles = []
            for item in removals:
                default = (1.0, 1.0, 1.0) if item["type"] == "erase" else (0.0, 0.0, 0.0)
                rectangles.append((element_rect(page, item), parse_color(item.get("fill", item.get("color")), default)))
            removed = apply_removals(page, rectangles, strict_graphics=opt_bool(job.options, "strictGraphics", False))
            for item in removals[:removed]:
                counts[item["type"]] = counts.get(item["type"], 0) + 1

        for item in items:
            kind = item["type"]
            if kind in REMOVAL_TYPES:
                continue
            if kind == "text":
                drawn = draw_text(page, item)
            elif kind == "image":
                images.insert(page, item)
                drawn = True
            elif kind in MARKUP_TYPES:
                drawn = add_markup(page, item, author)
            elif kind == "note":
                drawn = add_note(page, item, author)
            elif kind == "comment":
                drawn = add_comment(page, item, author)
            elif as_annotations:
                drawn = add_shape_annotation(page, item, author)
            elif kind in {"rect", "ellipse"}:
                drawn = draw_box(page, item)
            elif kind in {"line", "arrow"}:
                drawn = draw_segment(page, item)
            else:
                drawn = draw_ink(page, item)
            if drawn:
                counts[kind] = counts.get(kind, 0) + 1
            done += 1
            if done % 25 == 0:
                job.progress(progress_end * done / total, f"Applying change {done} of {total}")
    return counts


def highlight_searches(job: Job, document: pymupdf.Document) -> int:
    """Highlight every occurrence of the requested phrases."""
    searches = job.options.get("searches") or []
    if not isinstance(searches, list):
        raise EngineError("INVALID_OPTIONS", "The search list is not valid.")
    author = opt_str(job.options, "author", "", max_length=80).strip()
    hits = 0
    for search in searches[:50]:
        phrase = str(search.get("text") if isinstance(search, dict) else search or "").strip()
        if len(phrase) < 2:
            continue
        element = search if isinstance(search, dict) else {}
        kind = element.get("type") if element.get("type") in MARKUP_TYPES else "highlight"
        color = parse_color(element.get("color"), (1.0, 0.92, 0.23)) or (1.0, 0.92, 0.23)
        for page in document:
            make_upright(page)
            quads = page.search_for(phrase[:200], quads=True, flags=SEARCH_FLAGS)
            if not quads:
                continue
            if kind == "underline":
                annotation = page.add_underline_annot(quads=quads)
            elif kind == "strikeout":
                annotation = page.add_strikeout_annot(quads=quads)
            else:
                annotation = page.add_highlight_annot(quads=quads)
            _finish_annotation(annotation, {}, stroke=color, author=author)
            hits += len(quads)
            if hits > 20000:
                raise EngineError("LIMIT_EXCEEDED", "Too many matches. Use a more specific search phrase.")
    return hits


def edit_elements(job: Job) -> None:
    source = job.single_input()
    document = open_pdf(source)
    allowed = TOOL_ELEMENT_TYPES.get(job.tool, set())
    as_annotations = job.tool == "add-annotations"
    elements = job.options.get("elements") or []
    counts = apply_elements(job, document, elements, allowed, as_annotations=as_annotations)
    search_hits = highlight_searches(job, document) if job.tool == "highlight-text" else 0
    applied = sum(counts.values()) + search_hits
    if applied == 0:
        document.close()
        if job.tool == "highlight-text" and job.options.get("searches"):
            raise EngineError("NOTHING_TO_DO", "The search text was not found in this document, so nothing was highlighted.")
        raise EngineError("NOTHING_TO_DO", "Nothing was added to the document yet. Place at least one element on a page first.")

    if opt_bool(job.options, "flatten", False) and (as_annotations or job.tool == "highlight-text"):
        document.bake(annots=True, widgets=False)
        job.note("Annotations were flattened into the page and can no longer be edited or removed.")
    suffix = {
        "add-text": "text",
        "add-images": "images",
        "add-shapes": "shapes",
        "add-signatures": "signed",
        "highlight-text": "highlighted",
        "draw-on-pdf": "drawing",
        "add-annotations": "annotated",
    }.get(job.tool, "edited")
    output = job.out_path(f"{source.stem}-{suffix}.pdf")
    job.progress(0.9, "Writing the PDF")
    job.save_pdf(document, output, source)
    job.stats.update(pages=document.page_count, elements=counts, searchMatches=search_hits, applied=applied)
    document.close()
    job.add_output(output)


# --------------------------------------------------------------------------- forms

FIELD_KINDS = {
    pymupdf.PDF_WIDGET_TYPE_TEXT: "text",
    pymupdf.PDF_WIDGET_TYPE_CHECKBOX: "checkbox",
    pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON: "radio",
    pymupdf.PDF_WIDGET_TYPE_COMBOBOX: "select",
    pymupdf.PDF_WIDGET_TYPE_LISTBOX: "list",
    pymupdf.PDF_WIDGET_TYPE_SIGNATURE: "signature",
    pymupdf.PDF_WIDGET_TYPE_BUTTON: "button",
}
FLAG_READ_ONLY = 1
FLAG_REQUIRED = 2
FLAG_MULTILINE = 1 << 12
FLAG_PASSWORD = 1 << 13
FLAG_COMBO_EDIT = 1 << 18  # a drop-down that also accepts typed text


def has_xfa(document: pymupdf.Document) -> bool:
    try:
        kind, value = document.xref_get_key(document.pdf_catalog(), "AcroForm")
        if kind == "xref":
            form_xref = int(value.split()[0])
            return document.xref_get_key(form_xref, "XFA")[0] not in ("null", "")
        return "/XFA" in value
    except Exception:
        return False


def list_form_fields(document: pymupdf.Document) -> list[dict[str, Any]]:
    fields: list[dict[str, Any]] = []
    for page in document:
        width, height = page.rect.width, page.rect.height
        matrix = page.rotation_matrix
        for widget in page.widgets():
            kind = FIELD_KINDS.get(widget.field_type, "unknown")
            visual = pymupdf.Rect(widget.rect) * matrix
            visual.normalize()
            flags = int(widget.field_flags or 0)
            entry: dict[str, Any] = {
                "name": widget.field_name or "",
                "label": widget.field_label or "",
                "type": kind,
                "page": page.number + 1,
                "rect": [visual.x0 / width, visual.y0 / height, visual.width / width, visual.height / height],
                "readOnly": bool(flags & FLAG_READ_ONLY),
                "required": bool(flags & FLAG_REQUIRED),
            }
            if kind == "text":
                entry["value"] = widget.field_value or ""
                entry["multiline"] = bool(flags & FLAG_MULTILINE)
                entry["password"] = bool(flags & FLAG_PASSWORD)
                entry["maxLength"] = int(widget.text_maxlen or 0)
                entry["fontSize"] = float(widget.text_fontsize or 0)
            elif kind in {"checkbox", "radio"}:
                on_state = widget.on_state()
                entry["onState"] = str(on_state) if on_state not in (None, False) else "Yes"
                entry["checked"] = widget.field_value not in (None, False, "", "Off")
                entry["value"] = widget.field_value if isinstance(widget.field_value, str) else ""
            elif kind in {"select", "list"}:
                choices = []
                for choice in widget.choice_values or []:
                    if isinstance(choice, (list, tuple)):
                        choices.append({"value": str(choice[0]), "label": str(choice[-1])})
                    else:
                        choices.append({"value": str(choice), "label": str(choice)})
                entry["options"] = choices
                entry["value"] = widget.field_value if isinstance(widget.field_value, str) else ""
            fields.append(entry)
    return fields


def fill_forms(job: Job) -> None:
    source = job.single_input()
    document = open_pdf(source)
    values = job.options.get("values")
    if not isinstance(values, dict):
        raise EngineError("INVALID_OPTIONS", "The form values are missing.")
    flatten = opt_bool(job.options, "flatten", False)

    widget_total = 0
    filled = 0
    skipped_read_only = 0
    for page in document:
        for widget in page.widgets():
            widget_total += 1
            name = widget.field_name or ""
            if name not in values:
                continue
            kind = FIELD_KINDS.get(widget.field_type, "unknown")
            value = values[name]
            if int(widget.field_flags or 0) & FLAG_READ_ONLY:
                skipped_read_only += 1
                continue
            if kind == "text":
                text = "" if value is None else str(value)
                limit = int(widget.text_maxlen or 0)
                if limit and len(text) > limit:
                    raise EngineError("INVALID_OPTIONS", f"The value for “{name}” is longer than the {limit} characters this field allows.")
                if len(text) > 20000:
                    raise EngineError("LIMIT_EXCEEDED", f"The value for “{name}” is too long.")
                widget.field_value = text
            elif kind == "checkbox":
                widget.field_value = bool(value) and str(value).lower() not in {"off", "false", "0", "no"}
            elif kind == "radio":
                on_state = widget.on_state()
                widget.field_value = bool(value) and str(value) == str(on_state)
            elif kind in {"select", "list"}:
                text = "" if value is None else str(value)
                allowed = [str(choice[0] if isinstance(choice, (list, tuple)) else choice) for choice in (widget.choice_values or [])]
                labels = [str(choice[-1] if isinstance(choice, (list, tuple)) else choice) for choice in (widget.choice_values or [])]
                accepts_typed_text = kind == "select" and bool(int(widget.field_flags or 0) & FLAG_COMBO_EDIT)
                if text and allowed and text not in allowed and text not in labels and not accepts_typed_text:
                    raise EngineError("INVALID_OPTIONS", f"“{text}” is not one of the choices for “{name}”. Choose one of: {', '.join(labels[:12])}.")
                widget.field_value = text
            else:
                continue
            widget.update()
            filled += 1
        if page.number % 10 == 0:
            job.progress(0.8 * (page.number + 1) / document.page_count, f"Filling page {page.number + 1} of {document.page_count}")

    if widget_total == 0:
        message = "This PDF has no fillable form fields."
        if has_xfa(document):
            message = "This PDF uses an XFA (Adobe LiveCycle) form, which is not supported."
        else:
            message += " Use the Add text tool to type on top of a flat form."
        document.close()
        raise EngineError("NO_FORM_FIELDS", message)
    if filled == 0:
        document.close()
        raise EngineError("NOTHING_TO_DO", "No field values were provided, so the form was not changed.")
    if skipped_read_only:
        job.note(f"{plural(skipped_read_only, 'read-only field')} could not be changed.")
    if flatten:
        document.bake(annots=False, widgets=True)
        job.note("The form was flattened: the values are now part of the page and can no longer be edited.")
    output = job.out_path(f"{source.stem}-filled.pdf")
    job.progress(0.9, "Writing the PDF")
    job.save_pdf(document, output, source)
    job.stats.update(pages=document.page_count, fields=widget_total, filled=filled, flattened=flatten)
    document.close()
    job.add_output(output)
