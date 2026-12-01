"""Shared plumbing for the Paperloom processing engine.

The engine is a short-lived process. It receives one job description as JSON on
stdin and reports back with JSON lines on the protocol stream:

    {"event": "progress", "value": 0.4, "message": "Merging 2 of 5"}
    {"event": "result", "outputs": [...], "stats": {...}, "notes": [...]}
    {"event": "error", "code": "PASSWORD_REQUIRED", "message": "...", "detail": {...}}

Everything a library prints to stdout is diverted to stderr so the protocol
stream only ever carries these messages.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Sequence

import pymupdf

pymupdf.TOOLS.mupdf_display_errors(False)
pymupdf.TOOLS.mupdf_display_warnings(False)

POINTS_PER_MM = 72.0 / 25.4
MAX_PAGE_SIDE_PT = 14400.0

PAPER_SIZES = {
    "a3": (841.89, 1190.55),
    "a4": (595.28, 841.89),
    "a5": (419.53, 595.28),
    "letter": (612.0, 792.0),
    "legal": (612.0, 1008.0),
}

# Reading text from pages.
#
# A page may set "ffi" as a single glyph and expose it as the one character U+FB03. MuPDF
# passes such ligatures through by default, and then a search for "office" does not find the
# word and extracted text contains characters nobody typed. Whenever the engine searches or
# extracts text it therefore asks MuPDF to expand ligatures into their letters.
SEARCH_FLAGS = pymupdf.TEXTFLAGS_SEARCH & ~pymupdf.TEXT_PRESERVE_LIGATURES

LIGATURES = {"\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl", "\ufb05": "st", "\ufb06": "st"}
_LIGATURE_PATTERN = re.compile("[" + "".join(LIGATURES) + "]")


def reading_flags(base: int) -> int:
    """Text extraction flags that expand ligatures; ``base`` is one of MuPDF's TEXTFLAGS_* sets."""
    return base & ~pymupdf.TEXT_PRESERVE_LIGATURES


def expand_ligatures(text: str) -> str:
    """For text that comes from code which cannot be given flags (table finder, OCR text pages)."""
    return _LIGATURE_PATTERN.sub(lambda found: LIGATURES[found.group(0)], text)


class EngineError(Exception):
    """A failure with a stable code and a message that is safe to show to users."""

    def __init__(self, code: str, message: str, **detail: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail


# --------------------------------------------------------------------------- protocol

_protocol_stream = None


def install_protocol_stream() -> None:
    """Reserve the real stdout for protocol messages and send stray prints to stderr."""
    global _protocol_stream
    if _protocol_stream is not None:
        return
    protocol_fd = os.dup(1)
    _protocol_stream = os.fdopen(protocol_fd, "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)
    sys.stdout = sys.stderr


def emit(message: dict[str, Any]) -> None:
    stream = _protocol_stream or sys.__stdout__
    stream.write(json.dumps(message, ensure_ascii=False) + "\n")
    stream.flush()


def warn(message: str) -> None:
    """Tell the operator (server log) about something the user is not shown in detail."""
    emit({"event": "log", "level": "warn", "message": message[:1000]})


# Names of inputs that MuPDF had to repair while opening them (reported to the user as a note).
REPAIRED_INPUTS: list[str] = []


# --------------------------------------------------------------------------- job model


@dataclass
class InputFile:
    path: Path
    name: str
    kind: str = "pdf"
    password: str | None = None
    role: str = "main"
    key: str | None = None
    index: int = 0

    @property
    def stem(self) -> str:
        return safe_stem(Path(self.name).stem or "document")

    @property
    def extension(self) -> str:
        return Path(self.name).suffix.lower().lstrip(".")


@dataclass
class Job:
    tool: str
    inputs: list[InputFile]
    options: dict[str, Any]
    output_dir: Path
    work_dir: Path | None = None
    env: dict[str, Any] = field(default_factory=dict)
    outputs: list[dict[str, Any]] = field(default_factory=list)
    stats: dict[str, Any] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)
    _last_progress: float = 0.0
    _last_emit: float = 0.0
    _used_names: set[str] = field(default_factory=set)
    _scratch_count: int = 0

    # -- scratch space --------------------------------------------------------

    def scratch(self, prefix: str = "tmp") -> Path:
        """A fresh private directory for intermediate files (removed with the job)."""
        root = self.work_dir or (self.output_dir.parent / "work")
        self._scratch_count += 1
        directory = root / f"{prefix}-{self._scratch_count}"
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    def short_scratch(self, prefix: str = "tmp") -> Path:
        """A private directory with a short path, for programs that build deep trees inside it.

        LibreOffice and Chromium profiles nest many long folder names; below a job
        folder that can exceed the 260 character path limit on Windows, and the
        program then fails to start. The caller removes the directory when done;
        leftovers of killed jobs are swept by the server's janitor.
        """
        return Path(tempfile.mkdtemp(prefix=f"paperloom-{prefix}-"))

    # -- inputs ---------------------------------------------------------------

    def main_inputs(self) -> list[InputFile]:
        return [item for item in self.inputs if item.role == "main"]

    def single_input(self) -> InputFile:
        main = self.main_inputs()
        if len(main) != 1:
            raise EngineError("INVALID_OPTIONS", "This tool works on exactly one file at a time.")
        return main[0]

    def asset(self, key: str | None) -> InputFile | None:
        if not key:
            return None
        for item in self.inputs:
            if item.role != "main" and item.key == key:
                return item
        return None

    # -- reporting ------------------------------------------------------------

    def progress(self, value: float, message: str | None = None) -> None:
        value = max(0.0, min(1.0, float(value)))
        now = time.monotonic()
        # Throttle: at most ~8 updates a second unless progress jumps noticeably.
        if value < 1.0 and now - self._last_emit < 0.12 and value - self._last_progress < 0.05:
            return
        self._last_emit = now
        self._last_progress = value
        payload: dict[str, Any] = {"event": "progress", "value": round(value, 4)}
        if message:
            payload["message"] = message
        emit(payload)

    def note(self, text: str) -> None:
        if text not in self.notes:
            self.notes.append(text)

    # -- saving ---------------------------------------------------------------

    def save_pdf(self, document: pymupdf.Document, path: Path, source: InputFile | None = None, **options: Any) -> Protection | None:
        """Save a document; when it derives from a protected ``source`` the protection is kept."""
        save_pdf(document, path, **options)
        protection = read_protection(source) if source is not None else None
        if protection is not None:
            apply_protection(path, protection)
            if protection.user_password:
                self.note("The result is protected with the same password as the original file.")
            else:
                self.note("The result keeps the restrictions (permissions) of the original file.")
        return protection

    # -- outputs --------------------------------------------------------------

    def out_path(self, name: str) -> Path:
        """Return a unique path inside the output directory for a download name."""
        candidate = safe_filename(name)
        stem, suffix = os.path.splitext(candidate)
        counter = 2
        while candidate.lower() in self._used_names:
            candidate = f"{stem}-{counter}{suffix}"
            counter += 1
        self._used_names.add(candidate.lower())
        return self.output_dir / candidate

    def add_output(self, path: Path, mime: str | None = None, **extra: Any) -> None:
        if not path.exists() or path.stat().st_size == 0:
            raise EngineError("INTERNAL", f"The engine produced an empty file ({path.name}).")
        entry = {
            "file": path.name,
            "name": path.name,
            "mime": mime or guess_mime(path.name),
            "size": path.stat().st_size,
        }
        entry.update(extra)
        self.outputs.append(entry)


MIME_BY_EXTENSION = {
    "pdf": "application/pdf",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "html": "text/html; charset=utf-8",
    "txt": "text/plain; charset=utf-8",
    "json": "application/json",
    "zip": "application/zip",
}


def guess_mime(name: str) -> str:
    return MIME_BY_EXTENSION.get(Path(name).suffix.lower().lstrip("."), "application/octet-stream")


_UNSAFE_NAME = re.compile(r'[\x00-\x1f<>:"/\\|?*]+')


def safe_stem(stem: str) -> str:
    cleaned = _UNSAFE_NAME.sub("_", stem).strip(" ._")
    return (cleaned or "document")[:120]


def safe_filename(name: str) -> str:
    stem, suffix = os.path.splitext(name)
    suffix = re.sub(r"[^A-Za-z0-9.]", "", suffix)[:10]
    return f"{safe_stem(stem)}{suffix.lower()}"


# --------------------------------------------------------------------------- option helpers


def opt_str(options: dict, key: str, default: str = "", choices: Sequence[str] | None = None, max_length: int = 20000) -> str:
    value = options.get(key, default)
    if value is None:
        value = default
    if not isinstance(value, str):
        value = str(value)
    if len(value) > max_length:
        raise EngineError("INVALID_OPTIONS", f"The value for “{key}” is too long.")
    if choices is not None and value not in choices:
        raise EngineError("INVALID_OPTIONS", f"“{value}” is not a valid choice for “{key}”.")
    return value


def opt_bool(options: dict, key: str, default: bool = False) -> bool:
    value = options.get(key, default)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


def opt_float(options: dict, key: str, default: float, minimum: float | None = None, maximum: float | None = None) -> float:
    value = options.get(key, default)
    if value is None or value == "":
        value = default
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise EngineError("INVALID_OPTIONS", f"“{key}” must be a number.") from None
    if number != number or number in (float("inf"), float("-inf")):
        raise EngineError("INVALID_OPTIONS", f"“{key}” must be a finite number.")
    if minimum is not None and number < minimum:
        raise EngineError("INVALID_OPTIONS", f"“{key}” must be at least {minimum:g}.")
    if maximum is not None and number > maximum:
        raise EngineError("INVALID_OPTIONS", f"“{key}” must be at most {maximum:g}.")
    return number


def opt_int(options: dict, key: str, default: int, minimum: int | None = None, maximum: int | None = None) -> int:
    return int(round(opt_float(options, key, default, minimum, maximum)))


def parse_color(value: Any, default: tuple[float, float, float] | None = (0.0, 0.0, 0.0)) -> tuple[float, float, float] | None:
    """Parse '#rgb' / '#rrggbb' into MuPDF's 0..1 float triple. 'none' gives None."""
    if value is None or value == "":
        return default
    if isinstance(value, (list, tuple)) and len(value) == 3:
        return tuple(max(0.0, min(1.0, float(channel))) for channel in value)  # type: ignore[return-value]
    text = str(value).strip().lower()
    if text in {"none", "transparent"}:
        return None
    match = re.fullmatch(r"#?([0-9a-f]{3}|[0-9a-f]{6})", text)
    if not match:
        raise EngineError("INVALID_OPTIONS", f"“{value}” is not a valid colour. Use the form #RRGGBB.")
    digits = match.group(1)
    if len(digits) == 3:
        digits = "".join(character * 2 for character in digits)
    return tuple(int(digits[offset:offset + 2], 16) / 255.0 for offset in (0, 2, 4))  # type: ignore[return-value]


def parse_pages(spec: Any, page_count: int, *, what: str = "pages") -> list[int]:
    """Turn '1-3, 7, 10-' (1-based, order preserved) into 0-based page indexes.

    Also understands 'all', 'odd', 'even', 'last' and descending ranges such as '9-5'.
    """
    if spec is None or spec == "":
        raise EngineError("INVALID_OPTIONS", f"No {what} were selected.")
    if isinstance(spec, (list, tuple)):
        tokens = [str(item) for item in spec]
    else:
        tokens = [token for token in re.split(r"[,\s;]+", str(spec).strip()) if token]
    if not tokens:
        raise EngineError("INVALID_OPTIONS", f"No {what} were selected.")
    if len(tokens) > 50000:
        raise EngineError("INVALID_OPTIONS", "The page selection is too long.")

    def resolve(text: str) -> int:
        if text == "last":
            return page_count
        if not text.isdigit():
            raise EngineError("INVALID_OPTIONS", f"“{text}” is not a page number. Use a form like 1-3, 5, 8-.")
        number = int(text)
        if number < 1 or number > page_count:
            raise EngineError(
                "INVALID_OPTIONS",
                f"Page {number} does not exist. This document has {page_count} page{'s' if page_count != 1 else ''}.",
            )
        return number

    pages: list[int] = []
    for raw in tokens:
        token = raw.strip().lower()
        if token == "all":
            pages.extend(range(page_count))
        elif token == "odd":
            pages.extend(range(0, page_count, 2))
        elif token == "even":
            pages.extend(range(1, page_count, 2))
        elif "-" in token:
            left, _, right = token.partition("-")
            first = resolve(left) if left else 1
            last = resolve(right) if right else page_count
            step = 1 if last >= first else -1
            pages.extend(number - 1 for number in range(first, last + step, step))
        else:
            pages.append(resolve(token) - 1)
    return pages


def page_window(options: dict, page_count: int, from_key: str = "fromPage", to_key: str = "toPage") -> range:
    """Read an inclusive 1-based from/to pair (0 or empty means open-ended)."""
    first = opt_int(options, from_key, 1, 0, 1_000_000) or 1
    last = opt_int(options, to_key, 0, 0, 1_000_000) or page_count
    first = max(1, min(first, page_count))
    last = max(1, min(last, page_count))
    if last < first:
        raise EngineError("INVALID_OPTIONS", "The last page must not be before the first page.")
    return range(first - 1, last)


# --------------------------------------------------------------------------- PDF helpers


def open_pdf(source: InputFile) -> pymupdf.Document:
    """Open a PDF, authenticating if needed, with user-facing errors."""
    try:
        document = pymupdf.open(str(source.path), filetype="pdf")
    except Exception:
        raise EngineError(
            "CORRUPT_FILE",
            f"“{source.name}” could not be opened. The file is damaged or is not a real PDF. Try the Repair PDF tool.",
            file=source.name,
            index=source.index,
        ) from None
    if document.needs_pass:
        if not source.password:
            document.close()
            raise EngineError(
                "PASSWORD_REQUIRED",
                f"“{source.name}” is password protected. Enter its password to continue.",
                file=source.name,
                index=source.index,
            )
        if not document.authenticate(source.password):
            document.close()
            raise EngineError(
                "WRONG_PASSWORD",
                f"The password for “{source.name}” is not correct.",
                file=source.name,
                index=source.index,
            )
    if document.page_count == 0:
        document.close()
        raise EngineError(
            "CORRUPT_FILE",
            f"“{source.name}” has no readable pages. Try the Repair PDF tool.",
            file=source.name,
            index=source.index,
        )
    if document.is_repaired and source.name not in REPAIRED_INPUTS:
        REPAIRED_INPUTS.append(source.name)
    return document


def save_pdf(document: pymupdf.Document, path: Path, *, garbage: int = 3, deflate: bool = True, **extra: Any) -> None:
    """Write a full (non-incremental), unencrypted save."""
    options: dict[str, Any] = {"garbage": garbage, "deflate": deflate, "use_objstms": 1, "encryption": pymupdf.PDF_ENCRYPT_NONE}
    options.update(extra)
    try:
        document.save(str(path), **options)
    except Exception:
        # Object streams are an optimisation; a few unusual files only save without them.
        options["use_objstms"] = 0
        document.save(str(path), **options)


@dataclass
class Protection:
    """How a result has to be encrypted to stay as protected as the file it came from."""

    user_password: str
    owner_password: str
    allow: Any
    exact: bool


def read_protection(source: InputFile) -> Protection | None:
    """Work out the passwords and permissions to re-apply to a file derived from ``source``.

    MuPDF writes edited documents unencrypted, so protection is re-applied afterwards:

    * restrictions without an open password stay restrictions without an open password;
    * a file opened with its open password keeps that open password and its restrictions;
    * a file opened with its owner password keeps that password.

    The original owner password cannot be recovered from a file, so when it is unknown a
    random one is used: the restrictions stay in force exactly as before.
    """
    import secrets

    import pikepdf

    supplied = source.password or ""
    try:
        pdf = pikepdf.open(source.path, password=supplied)
    except Exception:
        return None
    with pdf:
        if not pdf.is_encrypted:
            return None
        allow = pdf.allow
        owner_known = bool(supplied) and bool(pdf.owner_password_matched)
        opens_freely = not supplied
        if supplied:
            try:
                pikepdf.open(source.path, password="").close()
                opens_freely = True
            except Exception:
                opens_freely = False
        if opens_freely:
            return Protection("", supplied if owner_known else secrets.token_urlsafe(24), allow, owner_known)
        if owner_known:
            return Protection(supplied, supplied, allow, bool(pdf.user_password_matched))
        unrestricted = all(bool(flag) for flag in allow)
        return Protection(supplied, supplied if unrestricted else secrets.token_urlsafe(24), allow, False)


def apply_protection(path: Path, protection: Protection, *, linearize: bool = False) -> None:
    import pikepdf

    plain = path.with_name(path.stem + ".plain.pdf")
    path.replace(plain)
    try:
        with pikepdf.open(plain) as pdf:
            pdf.save(
                path,
                linearize=linearize,
                encryption=pikepdf.Encryption(user=protection.user_password, owner=protection.owner_password, R=6, aes=True, allow=protection.allow),
            )
    finally:
        plain.unlink(missing_ok=True)


def make_upright(page: pymupdf.Page) -> None:
    """Prepare a page for drawing in on-screen coordinates.

    Rotated pages are rewritten so their rotation is 0 while looking the same,
    and the existing content is wrapped in q/Q so its graphics state cannot leak
    into what is appended afterwards.
    """
    if page.rotation:
        page.remove_rotation()
    if not page.is_wrapped:
        page.wrap_contents()


def derotate_document(document: pymupdf.Document) -> None:
    """Make every page upright in memory so text coordinates match what is displayed."""
    for page in document:
        if page.rotation:
            page.remove_rotation()


def paper_size(name: str, orientation: str = "portrait") -> tuple[float, float]:
    width, height = PAPER_SIZES.get(name.lower(), PAPER_SIZES["a4"])
    if orientation == "landscape":
        width, height = height, width
    return width, height


def to_points(value: float, unit: str) -> float:
    if unit == "mm":
        return value * POINTS_PER_MM
    if unit == "cm":
        return value * POINTS_PER_MM * 10
    if unit == "in":
        return value * 72.0
    return value


_FONT_CODES = {
    ("sans", False, False): "helv",
    ("sans", True, False): "hebo",
    ("sans", False, True): "heit",
    ("sans", True, True): "hebi",
    ("serif", False, False): "tiro",
    ("serif", True, False): "tibo",
    ("serif", False, True): "tiit",
    ("serif", True, True): "tibi",
    ("mono", False, False): "cour",
    ("mono", True, False): "cobo",
    ("mono", False, True): "coit",
    ("mono", True, True): "cobi",
}
_UNICODE_CODES = {
    (False, False): "notos",
    (True, False): "notosbo",
    (False, True): "notosit",
    (True, True): "notosbi",
}
_font_cache: dict[str, pymupdf.Font] = {}


def load_font(code: str) -> pymupdf.Font:
    if code not in _font_cache:
        _font_cache[code] = pymupdf.Font(code)
    return _font_cache[code]


def font_candidates(family: str = "sans", bold: bool = False, italic: bool = False) -> list[pymupdf.Font]:
    """Fonts to try in order: the requested base font, a broad Unicode font, then CJK."""
    family = family if family in {"sans", "serif", "mono"} else "sans"
    candidates = [load_font(_FONT_CODES[(family, bold, italic)])]
    try:
        candidates.append(load_font(_UNICODE_CODES[(bold, italic)]))
    except Exception:
        pass
    try:
        candidates.append(load_font("cjk"))
    except Exception:
        pass
    return candidates


def split_font_runs(text: str, fonts: Sequence[pymupdf.Font]) -> list[tuple[pymupdf.Font, str]]:
    """Split text into runs so every character is drawn with a font that has its glyph."""
    runs: list[tuple[pymupdf.Font, str]] = []
    current_font: pymupdf.Font | None = None
    buffer: list[str] = []
    for character in text:
        chosen = fonts[0]
        if not character.isspace():
            for candidate in fonts:
                if candidate.has_glyph(ord(character)):
                    chosen = candidate
                    break
        elif current_font is not None:
            chosen = current_font
        if chosen is not current_font and buffer:
            runs.append((current_font, "".join(buffer)))  # type: ignore[arg-type]
            buffer = []
        current_font = chosen
        buffer.append(character)
    if buffer and current_font is not None:
        runs.append((current_font, "".join(buffer)))
    return runs


def text_width(text: str, fonts: Sequence[pymupdf.Font], size: float) -> float:
    return sum(font.text_length(run, fontsize=size) for font, run in split_font_runs(text, fonts))


def draw_text_line(
    page: pymupdf.Page,
    text: str,
    origin: tuple[float, float],
    fonts: Sequence[pymupdf.Font],
    size: float,
    *,
    color: tuple[float, float, float] = (0, 0, 0),
    opacity: float = 1.0,
    overlay: bool = True,
    morph: tuple[pymupdf.Point, pymupdf.Matrix] | None = None,
) -> float:
    """Draw one line with its baseline starting at ``origin``; returns the drawn width."""
    if not text:
        return 0.0
    writer = pymupdf.TextWriter(page.rect, opacity=opacity, color=color)
    cursor = pymupdf.Point(origin)
    start_x = cursor.x
    for font, run in split_font_runs(text, fonts):
        _, cursor = writer.append(cursor, run, font=font, fontsize=size)
    writer.write_text(page, overlay=overlay, morph=morph)
    return cursor.x - start_x


# --------------------------------------------------------------------------- external programs


def find_program(job: Job, key: str) -> str | None:
    """Path of an optional external program supplied by the host, if it exists."""
    value = (job.env or {}).get(key)
    if value and Path(str(value)).exists():
        return str(value)
    return None


def run_program(arguments: Sequence[str], *, timeout: float, cwd: Path | None = None, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    """Run an external converter without a shell, killing its whole tree on timeout."""
    creation_flags = 0
    popen_kwargs: dict[str, Any] = {}
    if os.name == "nt":
        creation_flags = subprocess.CREATE_NEW_PROCESS_GROUP | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        popen_kwargs["start_new_session"] = True
    process = subprocess.Popen(
        list(arguments),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=str(cwd) if cwd else None,
        env=env,
        creationflags=creation_flags,
        **popen_kwargs,
    )
    try:
        stdout, stderr = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        kill_process_tree(process)
        process.communicate()
        raise EngineError("TIMEOUT", "The conversion took too long and was stopped.") from None
    return subprocess.CompletedProcess(arguments, process.returncode, stdout.decode("utf-8", "replace"), stderr.decode("utf-8", "replace"))


def kill_process_tree(process: subprocess.Popen) -> None:
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False)
        else:
            import signal

            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
    except Exception:
        try:
            process.kill()
        except Exception:
            pass


def remove_tree(path: Path) -> None:
    shutil.rmtree(path, ignore_errors=True)


def plural(count: int, noun: str) -> str:
    return f"{count} {noun}{'' if count == 1 else 's'}"


def each_with_progress(job: Job, items: Iterable[Any], total: int, label: str, start: float = 0.0, end: float = 0.95):
    """Yield items while reporting evenly spaced progress between ``start`` and ``end``."""
    for position, item in enumerate(items):
        yield item
        fraction = (position + 1) / max(1, total)
        job.progress(start + (end - start) * fraction, f"{label} {position + 1} of {total}")
