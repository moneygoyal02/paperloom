"""Optimize tools: compress, optimize, flatten, remove metadata, linearize."""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

import pikepdf
import pymupdf

from .core import EngineError, InputFile, Job, apply_protection, open_pdf, opt_bool, opt_int, opt_str, read_protection
from .qpdfio import open_qpdf

COMPRESSION_PRESETS: dict[str, dict[str, Any]] = {
    "low": {"dpi_target": 220, "dpi_threshold": 260, "quality": 85, "lossless": "keep"},
    "recommended": {"dpi_target": 150, "dpi_threshold": 180, "quality": 70, "lossless": "color"},
    "extreme": {"dpi_target": 96, "dpi_threshold": 110, "quality": 48, "lossless": "all"},
}

# Writing a PDF again always moves its size by a few bytes: a fresh file identifier is stored,
# and its length depends on the random value. Such a difference is not compression. A result
# only counts as smaller when the gain exceeds that noise and shows in the reported percentage.
MIN_SAVING_BYTES = 64
MIN_SAVING_RATIO = 0.001


def _percent_saved(original: int, new: int) -> float:
    if original <= 0:
        return 0.0
    return round(max(0.0, (original - new) * 100.0 / original), 1)


def _is_smaller(original: int, new: int) -> bool:
    """True when ``new`` is smaller than ``original`` by more than rewrite noise."""
    return original - new >= max(MIN_SAVING_BYTES, original * MIN_SAVING_RATIO)


def _rewrite_options(dpi_target: int, dpi_threshold: int, quality: int, lossless: str) -> Any:
    """Image rewriting rules for MuPDF.

    Photos (lossy images) are resampled with a bicubic filter to exactly the target
    resolution and re-encoded as JPEG. Lossless images (screenshots, logos, masks)
    are resampled too, but only turned into JPEG when the level asks for it, because
    JPEG damages sharp edges. One-bit scans keep a much higher resolution so text
    stays readable. MuPDF keeps the original stream whenever the new one is not smaller.
    """
    native = pymupdf.mupdf
    options = native.PdfImageRewriterOptions()
    for family in ("color", "gray"):
        for kind in ("lossy", "lossless"):
            prefix = f"{family}_{kind}_image"
            to_jpeg = kind == "lossy" or lossless == "all" or (lossless == "color" and family == "color")
            setattr(options, f"{prefix}_recompress_method", native.FZ_RECOMPRESS_JPEG if to_jpeg else native.FZ_RECOMPRESS_LOSSLESS)
            setattr(options, f"{prefix}_recompress_quality", str(quality))
            if dpi_target:
                setattr(options, f"{prefix}_subsample_method", native.FZ_SUBSAMPLE_BICUBIC)
                setattr(options, f"{prefix}_subsample_threshold", dpi_threshold)
                setattr(options, f"{prefix}_subsample_to", dpi_target)
    if dpi_target:
        bitonal_target = max(200, dpi_target * 2)
        options.bitonal_image_recompress_method = native.FZ_RECOMPRESS_FAX
        options.bitonal_image_subsample_method = native.FZ_SUBSAMPLE_AVERAGE
        options.bitonal_image_subsample_threshold = int(bitonal_target * 1.5)
        options.bitonal_image_subsample_to = bitonal_target
    return options


def _recompress_images(job: Job, document: pymupdf.Document, *, dpi_target: int, dpi_threshold: int, quality: int, lossless: str = "color", grayscale: bool = False) -> None:
    try:
        document.rewrite_images(options=_rewrite_options(dpi_target, dpi_threshold, quality, lossless), set_to_gray=grayscale)
    except Exception as error:  # an unusual image must not sink the whole job
        job.note(f"Some images could not be recompressed ({str(error)[:120]}).")


def _subset_fonts(document: pymupdf.Document) -> None:
    try:
        document.subset_fonts()
    except Exception:
        pass


def _save_compact(job: Job, document: pymupdf.Document, path: Path, source: InputFile | None, *, object_streams: bool = True, garbage: int = 4, deflate: bool = True) -> None:
    extra: dict[str, Any] = {"deflate_images": deflate, "deflate_fonts": deflate}
    if not object_streams:
        extra["use_objstms"] = 0
    job.save_pdf(document, path, source, garbage=garbage, deflate=deflate, **extra)


def compress_pdf(job: Job) -> None:
    level = opt_str(job.options, "level", "recommended", list(COMPRESSION_PRESETS))
    preset = COMPRESSION_PRESETS[level]
    sources = job.main_inputs()
    total_before = 0
    total_after = 0
    reduced_files = 0

    for position, source in enumerate(sources):
        original_size = source.path.stat().st_size
        output = job.out_path(f"{source.stem}-compressed.pdf")
        base = position / len(sources)
        span = 1.0 / len(sources)

        job.progress(base + span * 0.1, f"Analysing {source.name}")
        document = open_pdf(source)
        page_count = document.page_count
        _recompress_images(job, document, **preset)
        job.progress(base + span * 0.6, f"Recompressing images in {source.name}")
        if level != "low":
            _subset_fonts(document)
        _save_compact(job, document, output, source)
        document.close()
        new_size = output.stat().st_size

        if not _is_smaller(original_size, new_size):
            # Image work did not pay off; a purely structural rewrite sometimes still does.
            structural = output.with_name(output.stem + ".structural.pdf")
            document = open_pdf(source)
            _save_compact(job, document, structural, source)
            document.close()
            if structural.stat().st_size < new_size:
                structural.replace(output)
                new_size = output.stat().st_size
            else:
                structural.unlink(missing_ok=True)

        reduced = _is_smaller(original_size, new_size)
        if not reduced:
            # Never hand back a file that is not really smaller: deliver the original bytes and say so.
            shutil.copyfile(source.path, output)
            new_size = original_size
        else:
            reduced_files += 1
        total_before += original_size
        total_after += new_size
        job.add_output(
            output,
            pages=page_count,
            originalSize=original_size,
            savedPercent=_percent_saved(original_size, new_size),
            reduced=reduced,
        )
        job.progress(base + span * 0.98, f"Compressed {position + 1} of {len(sources)} files")

    if reduced_files == 0:
        raise EngineError(
            "NOTHING_TO_DO",
            "No smaller file could be produced: "
            + ("this PDF is" if len(sources) == 1 else "these PDFs are")
            + " already compressed as far as this level allows. Try a stronger compression level.",
        )
    if reduced_files < len(sources):
        job.note("Some files were already fully compressed and are returned unchanged.")
    job.stats.update(
        level=level,
        originalSize=total_before,
        outputSize=total_after,
        savedPercent=_percent_saved(total_before, total_after),
        files=len(sources),
    )


def optimize_pdf(job: Job) -> None:
    source = job.single_input()
    options = job.options
    image_dpi = opt_int(options, "imageDpi", 150, 0, 1200)
    image_quality = opt_int(options, "imageQuality", 75, 5, 100)
    grayscale = opt_bool(options, "grayscale", False)
    subset_fonts = opt_bool(options, "subsetFonts", True)
    remove_unused = opt_bool(options, "removeUnused", True)
    compress_streams = opt_bool(options, "compressStreams", True)
    object_streams = opt_bool(options, "objectStreams", True)
    remove_metadata = opt_bool(options, "removeMetadata", False)
    remove_thumbnails = opt_bool(options, "removeThumbnails", True)
    remove_javascript = opt_bool(options, "removeJavascript", False)
    remove_attachments = opt_bool(options, "removeAttachments", False)
    remove_bookmarks = opt_bool(options, "removeBookmarks", False)
    linearize = opt_bool(options, "linearize", False)

    original_size = source.path.stat().st_size
    document = open_pdf(source)
    page_count = document.page_count
    actions: list[str] = []

    if image_dpi or grayscale:
        job.progress(0.15, "Resampling images")
        threshold = int(image_dpi * 1.15) + 1 if image_dpi else 0
        _recompress_images(job, document, dpi_target=image_dpi, dpi_threshold=threshold, quality=image_quality, grayscale=grayscale)
        if image_dpi:
            actions.append(f"Images above {image_dpi} dpi resampled (JPEG quality {image_quality})")
        if grayscale:
            actions.append("Images converted to greyscale")
    if subset_fonts:
        job.progress(0.45, "Subsetting fonts")
        _subset_fonts(document)
        actions.append("Embedded fonts subset to the characters in use")

    if remove_metadata or remove_thumbnails or remove_javascript or remove_attachments:
        document.scrub(
            attached_files=remove_attachments,
            clean_pages=False,
            embedded_files=remove_attachments,
            hidden_text=False,
            javascript=remove_javascript,
            metadata=remove_metadata,
            redactions=False,
            redact_images=0,
            remove_links=False,
            reset_fields=False,
            reset_responses=False,
            thumbnails=remove_thumbnails,
            xml_metadata=remove_metadata,
        )
        if remove_metadata:
            actions.append("Document metadata removed")
        if remove_thumbnails:
            actions.append("Embedded page thumbnails removed")
        if remove_javascript:
            actions.append("JavaScript removed")
        if remove_attachments:
            actions.append("File attachments removed")
    if remove_bookmarks and document.get_toc(simple=True):
        document.set_toc([])
        actions.append("Bookmarks removed")
    if remove_unused:
        actions.append("Unused and duplicate objects removed")
    if compress_streams:
        actions.append("Streams compressed")

    output = job.out_path(f"{source.stem}-optimized.pdf")
    job.progress(0.7, "Writing the optimized PDF")
    _save_compact(job, document, output, None, object_streams=object_streams, garbage=4 if remove_unused else 1, deflate=compress_streams)
    document.close()

    protection = read_protection(source)
    if linearize:
        job.progress(0.88, "Linearizing for fast web view")
        actions.append("Linearized for fast web view")
    if protection is not None:
        apply_protection(output, protection, linearize=linearize)
        job.note("The result is protected the same way as the original file.")
    elif linearize:
        staged = output.with_name(output.stem + ".staged.pdf")
        output.replace(staged)
        with pikepdf.open(staged) as pdf:
            pdf.save(output, linearize=True)
        staged.unlink(missing_ok=True)

    new_size = output.stat().st_size
    job.stats.update(
        pages=page_count,
        originalSize=original_size,
        outputSize=new_size,
        savedPercent=_percent_saved(original_size, new_size),
        actions=actions,
    )
    if not _is_smaller(original_size, new_size):
        job.note("The result is not noticeably smaller than the original with these settings. The file was already compact.")
    job.add_output(output, pages=page_count, originalSize=original_size)


def _count_annotations(document: pymupdf.Document) -> tuple[int, int]:
    annotations = 0
    widgets = 0
    for page in document:
        annotations += sum(1 for _ in page.annots())
        widgets += sum(1 for _ in page.widgets())
    return annotations, widgets


def _rasterize(job: Job, document: pymupdf.Document, dpi: int, base: float, span: float) -> pymupdf.Document:
    flattened = pymupdf.open()
    total = document.page_count
    for index in range(total):
        page = document[index]
        pixmap = page.get_pixmap(dpi=dpi, alpha=False)
        target = flattened.new_page(width=page.rect.width, height=page.rect.height)
        target.insert_image(target.rect, stream=pixmap.tobytes("jpeg", jpg_quality=88))
        job.progress(base + span * (index + 1) / total, f"Flattening page {index + 1} of {total}")
    return flattened


def flatten_pdf(job: Job) -> None:
    options = job.options
    flatten_forms = opt_bool(options, "forms", True)
    flatten_annotations = opt_bool(options, "annotations", True)
    rasterize = opt_bool(options, "rasterize", False)
    dpi = opt_int(options, "dpi", 200, 72, 600)
    if not (flatten_forms or flatten_annotations or rasterize):
        raise EngineError("INVALID_OPTIONS", "Choose at least one thing to flatten.")

    sources = job.main_inputs()
    prepared: list[tuple[InputFile, pymupdf.Document, int, int]] = []
    touched = 0
    for position, source in enumerate(sources):
        document = open_pdf(source)
        annotations, widgets = _count_annotations(document)
        base = position / len(sources)
        if rasterize:
            result = _rasterize(job, document, dpi, base, 0.8 / len(sources))
            document.close()
            document = result
            touched += 1
        else:
            relevant = (annotations if flatten_annotations else 0) + (widgets if flatten_forms else 0)
            if relevant:
                document.bake(annots=flatten_annotations, widgets=flatten_forms)
                touched += 1
        prepared.append((source, document, annotations, widgets))
        job.progress(base + 0.8 / len(sources), f"Flattened {position + 1} of {len(sources)} files")

    if touched == 0:
        for _, document, _, _ in prepared:
            document.close()
        wanted = " or ".join(filter(None, ["form fields" if flatten_forms else "", "annotations" if flatten_annotations else ""]))
        raise EngineError("NOTHING_TO_DO", f"No {wanted} were found, so there is nothing to flatten. Turn on “Flatten to images” to flatten the whole page.")

    total_annotations = 0
    total_widgets = 0
    for source, document, annotations, widgets in prepared:
        output = job.out_path(f"{source.stem}-flattened.pdf")
        if rasterize:
            job.save_pdf(document, output, source, garbage=3)
        else:
            job.save_pdf(document, output, source)
        total_annotations += annotations if (flatten_annotations or rasterize) else 0
        total_widgets += widgets if (flatten_forms or rasterize) else 0
        job.add_output(output, pages=document.page_count, annotations=annotations, formFields=widgets)
        document.close()
    if rasterize:
        job.note("Pages were converted to images, so their text can no longer be selected or searched.")
    job.stats.update(files=len(sources), annotations=total_annotations, formFields=total_widgets, rasterized=rasterize)


_METADATA_LABELS = {
    "title": "Title",
    "author": "Author",
    "subject": "Subject",
    "keywords": "Keywords",
    "creator": "Creator",
    "producer": "Producer",
    "creationDate": "Created",
    "modDate": "Modified",
    "trapped": "Trapped",
}


def read_metadata(document: pymupdf.Document) -> dict[str, str]:
    found: dict[str, str] = {}
    for key, label in _METADATA_LABELS.items():
        value = (document.metadata or {}).get(key)
        if value:
            found[label] = str(value)[:300]
    return found


def remove_metadata(job: Job) -> None:
    options = job.options
    remove_attachments = opt_bool(options, "attachments", False)
    remove_javascript = opt_bool(options, "javascript", False)
    remove_thumbnails = opt_bool(options, "thumbnails", True)
    sources = job.main_inputs()
    cleaned_files = 0
    prepared: list[tuple[InputFile, pymupdf.Document, dict[str, Any]]] = []

    for position, source in enumerate(sources):
        document = open_pdf(source)
        before = read_metadata(document)
        has_xmp = bool((document.get_xml_metadata() or "").strip())
        attachments = document.embfile_count() if remove_attachments else 0
        report = {"removed": before, "xmp": has_xmp, "attachments": attachments}
        if before or has_xmp or attachments or remove_javascript:
            document.scrub(
                attached_files=remove_attachments,
                clean_pages=False,
                embedded_files=remove_attachments,
                hidden_text=False,
                javascript=remove_javascript,
                metadata=True,
                redactions=False,
                redact_images=0,
                remove_links=False,
                reset_fields=False,
                reset_responses=False,
                thumbnails=remove_thumbnails,
                xml_metadata=True,
            )
            if before or has_xmp or attachments:
                cleaned_files += 1
        prepared.append((source, document, report))
        job.progress(0.6 * (position + 1) / len(sources), f"Cleaned {position + 1} of {len(sources)} files")

    if cleaned_files == 0:
        for _, document, _ in prepared:
            document.close()
        raise EngineError("NOTHING_TO_DO", "No metadata was found in " + ("this PDF" if len(sources) == 1 else "these PDFs") + ", so there is nothing to remove.")

    for position, (source, document, report) in enumerate(prepared):
        output = job.out_path(f"{source.stem}-no-metadata.pdf")
        # A full rewrite with garbage collection physically drops the old metadata objects.
        protection = job.save_pdf(document, output, source, garbage=4)
        document.close()
        check = pymupdf.open(str(output), filetype="pdf")
        if check.needs_pass and protection is not None:
            check.authenticate(protection.user_password)
        leftovers = read_metadata(check)
        leftover_xmp = bool((check.get_xml_metadata() or "").strip())
        check.close()
        if leftovers or leftover_xmp:
            raise EngineError("INTERNAL", f"Metadata could not be fully removed from “{source.name}”.")
        job.add_output(output, removedFields=len(report["removed"]), xmpRemoved=report["xmp"], attachmentsRemoved=report["attachments"])
        job.progress(0.6 + 0.38 * (position + 1) / len(prepared), "Writing files")

    first_report = prepared[0][2]
    job.stats.update(
        files=len(sources),
        removed=first_report["removed"] if len(sources) == 1 else None,
        xmpRemoved=any(report["xmp"] for _, _, report in prepared),
        attachmentsRemoved=sum(report["attachments"] for _, _, report in prepared),
    )


def linearize_pdf(job: Job) -> None:
    sources = job.main_inputs()
    already = 0
    for position, source in enumerate(sources):
        output = job.out_path(f"{source.stem}-web.pdf")
        with open_qpdf(source) as pdf:
            was_linearized = bool(pdf.is_linearized)
            page_count = len(pdf.pages)
            pdf.save(output, linearize=True, encryption=bool(pdf.is_encrypted))
        with pikepdf.open(output, password=source.password or "") as check:
            if not check.is_linearized:
                raise EngineError("INTERNAL", f"“{source.name}” could not be linearized.")
        already += 1 if was_linearized else 0
        job.add_output(output, pages=page_count, wasLinearized=was_linearized)
        job.progress(0.98 * (position + 1) / len(sources), f"Linearized {position + 1} of {len(sources)} files")
    if already and already == len(sources):
        job.note("The input was already linearized; it has been rewritten and re-linearized.")
    job.stats.update(files=len(sources), linearized=True)
