"""Shared fixtures: every sample document is generated here, nothing is checked in."""

from __future__ import annotations

import io
import json
import os
import random
import shutil
import subprocess
import sys
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pikepdf
import pymupdf
import pytest
from PIL import Image, ImageDraw

ENGINE_ROOT = Path(__file__).resolve().parents[1]
PROJECT_ROOT = ENGINE_ROOT.parent
sys.path.insert(0, str(ENGINE_ROOT))

from pdfengine.__main__ import _tool_table  # noqa: E402
from pdfengine.core import EngineError, InputFile, Job  # noqa: E402
from pdfengine.inspection import INSPECTORS  # noqa: E402

A4 = (595.28, 841.89)
LETTER = (612.0, 792.0)
LOREM = (
    "Paperloom keeps every document tidy. Quarterly revenue grew by twelve percent while costs stayed flat. "
    "The committee approved the proposal after a short discussion and asked for a follow-up report in March."
)


# --------------------------------------------------------------------------- host tools


def _first_existing(candidates: list[Any]) -> str | None:
    for candidate in candidates:
        if candidate and Path(str(candidate)).exists():
            return str(candidate)
    return None


def detect_host_env() -> dict[str, Any]:
    tools = PROJECT_ROOT / "tools"
    soffice = _first_existing(
        [
            os.environ.get("SOFFICE_PATH"),
            *tools.glob("libreoffice/**/program/soffice.exe"),
            shutil.which("soffice"),
            shutil.which("libreoffice"),
            "/usr/bin/soffice",
            "C:/Program Files/LibreOffice/program/soffice.exe",
        ]
    )
    ghostscript = _first_existing(
        [
            os.environ.get("GHOSTSCRIPT_PATH"),
            *tools.glob("ghostscript/bin/gswin64c.exe"),
            shutil.which("gs"),
            shutil.which("gswin64c"),
        ]
    )
    chrome = _first_existing(
        [
            os.environ.get("CHROME_PATH"),
            shutil.which("chromium"),
            shutil.which("chromium-browser"),
            shutil.which("google-chrome"),
            "C:/Program Files/Google/Chrome/Application/chrome.exe",
            "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ]
    )
    tessdata = _first_existing([os.environ.get("TESSDATA_PREFIX"), tools / "tessdata", "/usr/share/tesseract-ocr/5/tessdata"])
    return {"soffice": soffice, "ghostscript": ghostscript, "chrome": chrome, "tessdata": tessdata}


HOST_ENV = detect_host_env()


@pytest.fixture(scope="session")
def host_env() -> dict[str, Any]:
    return dict(HOST_ENV)


# --------------------------------------------------------------------------- the local engine
#
# With PAPERLOOM_ENGINE=rust the tools the Rust engine already implements run through its native
# command-line program instead of the Python handlers. The tests and what they assert stay the same,
# which makes this suite the yardstick for the engine that runs in the browser.

RUST_ENGINE = os.environ.get("PAPERLOOM_ENGINE") == "rust"
RUST_BINARY = Path(
    os.environ.get("PAPERLOOM_ENGINE_BIN")
    or PROJECT_ROOT / "local-engine" / "target" / "release" / ("paperloom-engine.exe" if os.name == "nt" else "paperloom-engine")
)
# The 16 tools of phase 2 (docs/09-phase-2-plan.md, section 3.1). PAPERLOOM_RUST_TOOLS narrows the
# list, for working on one tool at a time.
RUST_TOOLS = {
    "merge-pdf",
    "split-pdf",
    "remove-pages",
    "extract-pages",
    "organize-pdf",
    "rotate-pdf",
    "add-page-numbers",
    "add-watermark",
    "crop-pdf",
    "repair-pdf",
    "remove-metadata",
    "jpg-to-pdf",
    "png-to-pdf",
    "protect-pdf",
    "unlock-pdf",
    "change-permissions",
}
# The tools of phase 3 that the engine has so far (docs/12-phase-3-plan.md): those that draw
# pages and read their text.
RUST_TOOLS |= {
    "pdf-to-jpg",
    "pdf-to-png",
    "pdf-to-txt",
}
# ... and those that put something on pages: the eight tools of the editor, the form filler and
# Flatten PDF.
RUST_TOOLS |= {
    "edit-pdf",
    "add-text",
    "add-images",
    "add-shapes",
    "add-signatures",
    "highlight-text",
    "draw-on-pdf",
    "add-annotations",
    "fill-pdf-forms",
    "flatten-pdf",
}
# ... and the tools of step 3c of phase 3: the delicate and the borrowed.
RUST_TOOLS |= {
    "txt-to-pdf",
    "compare-pdf",
    "pdf-to-html",
    "compress-pdf",
    "optimize-pdf",
    "redact-pdf",
}
# ... and the one tool of phase 4 that is the engine's own work from end to end: Sign PDF, with
# the digital signature it makes itself (local-engine/crates/sign).
RUST_TOOLS |= {
    "sign-pdf",
}
if os.environ.get("PAPERLOOM_RUST_TOOLS"):
    RUST_TOOLS &= {name.strip() for name in os.environ["PAPERLOOM_RUST_TOOLS"].split(",")}
# Whether `open_checked` also asks qpdf for every fault it finds in a result. Set to "all" for a
# sweep over both engines; by default it holds for the engine of the visitor's device.
STRICT_SYNTAX = os.environ.get("PAPERLOOM_STRICT_SYNTAX", "rust" if RUST_ENGINE else "") in {"rust", "all"}


def runs_in_rust(tool: str, options: dict | None) -> bool:
    """Whether this job goes to the Rust engine: every job of the tools it has."""
    return RUST_ENGINE and tool in RUST_TOOLS


def run_rust_engine(tool: str, files: list[Any], options: dict | None, passwords: dict | None, output_dir: Path, assets: dict | None = None, env: dict | None = None) -> SimpleNamespace:
    """Run one job with the native build of the Rust engine; raises EngineError as the handlers do.

    ``env`` is what a test says about its surroundings: without the language data of Tesseract
    there is no reader of scanned pages to hand to the engine.
    """
    tessdata = env["tessdata"] if env and "tessdata" in env else HOST_ENV.get("tessdata")
    payload = {
        "tool": tool,
        "options": dict(options or {}),
        "outputDir": str(output_dir),
        "inputs": [{"path": str(Path(item)), "name": Path(item).name, "password": (passwords or {}).get(index)} for index, item in enumerate(files)]
        + [{"path": str(Path(item)), "name": Path(item).name, "role": "asset", "key": key} for key, item in (assets or {}).items()],
        # Fast web view is the work of a helper the engine does not hold itself (in a browser:
        # qpdf as a module of its own). Here the helper is the qpdf of this environment.
        "linearizer": [sys.executable, str(Path(__file__).with_name("linearize_helper.py"))],
    }
    if tessdata:
        # Reading scanned pages is the work of such a helper as well (in a browser: Tesseract as a
        # module of its own). Here it is the Tesseract of this environment, with its language data.
        payload["recogniser"] = [sys.executable, str(Path(__file__).with_name("ocr_helper.py")), str(tessdata)]
    completed = subprocess.run([str(RUST_BINARY)], input=json.dumps(payload).encode("utf-8"), capture_output=True, timeout=300)
    if os.environ.get("PAPERLOOM_ENGINE_LOG"):
        # Which tests really went through the Rust engine: one line per job.
        with open(os.environ["PAPERLOOM_ENGINE_LOG"], "a", encoding="utf-8") as log:
            log.write(f"{os.environ.get('PYTEST_CURRENT_TEST', '?').split(' ')[0]}\t{tool}\n")
    lines = completed.stdout.decode("utf-8").strip().splitlines()
    assert lines, f"the Rust engine printed nothing (exit code {completed.returncode}): {completed.stderr.decode('utf-8', 'replace')[:500]}"
    answer = json.loads(lines[-1])
    if answer["event"] == "error":
        raise EngineError(answer["code"], answer["message"], **answer.get("detail", {}))
    return SimpleNamespace(tool=tool, stats=answer["stats"], notes=answer["notes"], outputs=answer["outputs"], output_dir=output_dir)


# --------------------------------------------------------------------------- running tools


@dataclass
class ToolResult:
    job: Job
    paths: list[Path] = field(default_factory=list)

    @property
    def stats(self) -> dict[str, Any]:
        return self.job.stats

    @property
    def notes(self) -> list[str]:
        return self.job.notes

    @property
    def entries(self) -> list[dict[str, Any]]:
        return self.job.outputs

    @property
    def path(self) -> Path:
        assert len(self.paths) == 1, f"expected one output, got {[p.name for p in self.paths]}"
        return self.paths[0]


class Runner:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.counter = 0
        self.tools = _tool_table()

    def _job(self, tool: str, files: list[Any], options: dict | None, passwords: dict | None, assets: dict | None, env: dict | None) -> Job:
        self.counter += 1
        base = self.root / f"job-{self.counter:04d}"
        inputs: list[InputFile] = []
        for index, item in enumerate(files):
            path = Path(item)
            inputs.append(InputFile(path=path, name=path.name, password=(passwords or {}).get(index), index=index))
        for key, item in (assets or {}).items():
            path = Path(item)
            inputs.append(InputFile(path=path, name=path.name, role="asset", key=key, index=-1))
        output_dir = base / "out"
        output_dir.mkdir(parents=True)
        merged_env = dict(HOST_ENV)
        merged_env.update(env or {})
        return Job(tool=tool, inputs=inputs, options=dict(options or {}), output_dir=output_dir, work_dir=base / "work", env=merged_env)

    def _rust_output_dir(self) -> Path:
        self.counter += 1
        output_dir = self.root / f"job-{self.counter:04d}" / "out"
        output_dir.mkdir(parents=True)
        return output_dir

    def run(self, tool: str, files: list[Any], options: dict | None = None, *, passwords: dict | None = None, assets: dict | None = None, env: dict | None = None) -> ToolResult:
        if runs_in_rust(tool, options):
            job = run_rust_engine(tool, files, options, passwords, self._rust_output_dir(), assets, env)
        else:
            job = self._job(tool, files, options, passwords, assets, env)
            self.tools[tool](job)
        assert job.outputs, "tool finished without outputs"
        paths = [job.output_dir / entry["file"] for entry in job.outputs]
        for path in paths:
            assert path.is_file() and path.stat().st_size > 0
        return ToolResult(job=job, paths=paths)

    def fails(self, tool: str, files: list[Any], options: dict | None = None, **kwargs: Any) -> EngineError:
        if runs_in_rust(tool, options):
            output_dir = self._rust_output_dir()
            with pytest.raises(EngineError) as caught:
                run_rust_engine(tool, files, options, kwargs.get("passwords"), output_dir, kwargs.get("assets"), kwargs.get("env"))
            assert not any(output_dir.iterdir()), "a failed job left a file behind"
            return caught.value
        job = self._job(tool, files, options, kwargs.get("passwords"), kwargs.get("assets"), kwargs.get("env"))
        with pytest.raises(EngineError) as caught:
            self.tools[tool](job)
        assert not any(job.output_dir.iterdir()) or caught.value.code in {"NOTHING_TO_DO", "LIMIT_EXCEEDED", "INTERNAL", "CONVERSION_FAILED", "NO_TEXT"}
        return caught.value

    def inspect(self, name: str, file: Any, options: dict | None = None, *, password: str | None = None) -> dict[str, Any]:
        if name == "form-fields" and runs_in_rust("fill-pdf-forms", None):
            # What the interface asks about a form is a question to the Rust engine as well.
            return run_rust_engine("form-fields", [file], options, {0: password} if password else None, self._rust_output_dir()).stats
        if name == "search" and runs_in_rust("redact-pdf", None):
            # ... and so is where something stands in a file, which the page for redacting asks.
            return run_rust_engine("find-text", [file], options, {0: password} if password else None, self._rust_output_dir()).stats
        job = self._job("inspect", [file], options, {0: password} if password else None, None, None)
        return INSPECTORS[name](job)


@pytest.fixture()
def run(tmp_path: Path) -> Runner:
    return Runner(tmp_path)


# --------------------------------------------------------------------------- helpers for assertions


def open_checked(path: Path, password: str | None = None) -> pymupdf.Document:
    """Open a result the way a strict reader would: it must parse without repair.

    Of what the engine of the visitor's device writes, qpdf is also asked what it finds wrong
    with the file as a whole - every object and the content of every page. (It found a list of
    page content with a "nothing" in it, left by a piece that a damaged file had lost.)
    """
    with pikepdf.open(path, password=password or "") as strict:
        assert len(strict.pages) > 0
        if STRICT_SYNTAX:
            problems = [str(problem) for problem in strict.check_pdf_syntax()]
            assert not problems, f"{path.name}: qpdf finds {problems[:3]}"
    document = pymupdf.open(str(path), filetype="pdf")
    if document.needs_pass:
        assert password and document.authenticate(password)
    assert not document.is_repaired, f"{path.name} needed repair"
    return document


def page_texts(path: Path, password: str | None = None) -> list[str]:
    document = open_checked(path, password)
    texts = [page.get_text("text") for page in document]
    document.close()
    return texts


def page_count(path: Path, password: str | None = None) -> int:
    document = open_checked(path, password)
    count = document.page_count
    document.close()
    return count


# --------------------------------------------------------------------------- PDF samples


def _text_page(document: pymupdf.Document, text: str, size: tuple[float, float] = A4, body: str = LOREM) -> pymupdf.Page:
    page = document.new_page(width=size[0], height=size[1])
    page.insert_text((72, 90), text, fontsize=20, fontname="hebo")
    page.insert_textbox(pymupdf.Rect(72, 120, size[0] - 72, 320), body, fontsize=11, fontname="helv")
    return page


@pytest.fixture(scope="session")
def samples(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return tmp_path_factory.mktemp("samples")


@pytest.fixture(scope="session")
def text_pdf(samples: Path) -> Path:
    path = samples / "report.pdf"
    document = pymupdf.open()
    for number in range(1, 4):
        _text_page(document, f"Alpha page {number}")
    document.set_metadata({"title": "Annual Report", "author": "Dana Whitfield", "subject": "Finance", "keywords": "secret, internal", "creator": "UnitTest"})
    document.set_toc([[1, "Introduction", 1], [1, "Results", 2], [2, "Details", 3]])
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def revised_pdf(samples: Path, text_pdf: Path) -> Path:
    """The report in a second version: two words changed on page 2, and a page added."""
    path = samples / "report-v2.pdf"
    document = pymupdf.open(str(text_pdf))
    page = document[1]
    target = page.search_for("twelve percent")[0]
    page.add_redact_annot(target, fill=(1, 1, 1))
    page.apply_redactions()
    page.insert_text((target.x0, target.y1 - 2.5), "fifteen percent", fontsize=11)
    extra = document.new_page(width=A4[0], height=A4[1])
    extra.insert_text((72, 90), "Appendix added in version two", fontsize=14)
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def second_pdf(samples: Path) -> Path:
    path = samples / "appendix.pdf"
    document = pymupdf.open()
    for number in range(1, 3):
        _text_page(document, f"Beta page {number}", LETTER)
    document.set_toc([[1, "Appendix", 1]])
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def mixed_pdf(samples: Path) -> Path:
    """Twelve pages in three sizes and both orientations."""
    path = samples / "mixed-sizes.pdf"
    document = pymupdf.open()
    sizes = [A4, LETTER, (A4[1], A4[0]), (419.53, 595.28)]
    for number in range(1, 13):
        _text_page(document, f"Mixed page {number}", sizes[(number - 1) % len(sizes)])
    document.set_metadata({"title": "Mixed sizes", "producer": "UnitTest"})
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def large_pdf(samples: Path) -> Path:
    path = samples / "large-600-pages.pdf"
    document = pymupdf.open()
    for number in range(1, 601):
        page = document.new_page(width=A4[0], height=A4[1])
        page.insert_text((72, 90), f"Large page {number}", fontsize=18)
        page.insert_textbox(pymupdf.Rect(72, 120, 520, 400), LOREM * 3, fontsize=10)
    document.save(str(path), deflate=True)
    document.close()
    return path


def _photo(width: int, height: int, seed: int) -> bytes:
    randomizer = random.Random(seed)
    image = Image.new("RGB", (width, height))
    draw = ImageDraw.Draw(image)
    for _ in range(260):
        x, y = randomizer.randrange(width), randomizer.randrange(height)
        radius = randomizer.randrange(20, 220)
        color = tuple(randomizer.randrange(256) for _ in range(3))
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=color)
    noise = Image.effect_noise((width, height), 28).convert("RGB")
    image = Image.blend(image, noise, 0.18)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=96)
    return buffer.getvalue()


@pytest.fixture(scope="session")
def photo_pdf(samples: Path) -> Path:
    """Image-heavy PDF with oversampled photos: a realistic compression candidate."""
    path = samples / "photos.pdf"
    document = pymupdf.open()
    for number in range(4):
        page = document.new_page(width=A4[0], height=A4[1])
        page.insert_text((72, 60), f"Photo page {number + 1}", fontsize=16)
        page.insert_image(pymupdf.Rect(72, 90, 523, 428), stream=_photo(2400, 1800, number))
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def scanned_pdf(samples: Path, text_pdf: Path) -> Path:
    """Image-only pages (no text layer), like the output of a scanner."""
    path = samples / "scanned.pdf"
    source = pymupdf.open(str(text_pdf))
    document = pymupdf.open()
    for page in source:
        pixmap = page.get_pixmap(dpi=200, colorspace=pymupdf.csGRAY)
        target = document.new_page(width=page.rect.width, height=page.rect.height)
        target.insert_image(target.rect, stream=pixmap.tobytes("png"))
    document.set_metadata({"producer": "ScanStation 3000", "creator": "Front desk scanner"})
    document.save(str(path))
    document.close()
    source.close()
    return path


@pytest.fixture(scope="session")
def encrypted_pdf(samples: Path, text_pdf: Path) -> Path:
    path = samples / "locked.pdf"
    with pikepdf.open(text_pdf) as pdf:
        pdf.save(path, encryption=pikepdf.Encryption(user="s3cret!", owner="0wner!", R=6))
    return path


@pytest.fixture(scope="session")
def restricted_pdf(samples: Path, text_pdf: Path) -> Path:
    """No open password, but printing and copying are forbidden by an owner password."""
    path = samples / "restricted.pdf"
    with pikepdf.open(text_pdf) as pdf:
        allow = pikepdf.Permissions(extract=False, print_lowres=False, print_highres=False, modify_other=False)
        pdf.save(path, encryption=pikepdf.Encryption(user="", owner="0wner!", R=6, allow=allow))
    return path


@pytest.fixture(scope="session")
def truncated_pdf(samples: Path, mixed_pdf: Path) -> Path:
    path = samples / "truncated.pdf"
    data = mixed_pdf.read_bytes()
    path.write_bytes(data[: int(len(data) * 0.82)])
    return path


@pytest.fixture(scope="session")
def broken_xref_pdf(samples: Path, text_pdf: Path) -> Path:
    """Valid objects, but the cross-reference table and trailer are destroyed."""
    path = samples / "broken-xref.pdf"
    document = pymupdf.open(str(text_pdf))
    data = document.tobytes(deflate=False, use_objstms=0)
    document.close()
    position = data.rfind(b"xref")
    assert position > 0
    path.write_bytes(data[:position] + b"xref\n0 1\n0000000000 65535 f \ngarbage-instead-of-trailer\n%%EOF\n")
    return path


@pytest.fixture(scope="session")
def garbage_pdf(samples: Path) -> Path:
    path = samples / "not-really.pdf"
    path.write_bytes(b"%PDF-1.7\n" + random.Random(7).randbytes(4096))
    return path


@pytest.fixture(scope="session")
def fake_pdf(samples: Path) -> Path:
    path = samples / "renamed-text.pdf"
    path.write_text("This is just a text file that somebody renamed to .pdf\n" * 20, encoding="utf-8")
    return path


@pytest.fixture(scope="session")
def rotated_pdf(samples: Path) -> Path:
    """Pages stored sideways or upside down with a /Rotate entry that makes them display upright.

    This is what scanners and landscape exports produce. Every page *looks* like a normal A4
    portrait page with its heading at the top left; only the stored orientation differs.
    """
    path = samples / "rotated.pdf"
    document = pymupdf.open()
    for rotation in (0, 90, 180, 270):
        upright = pymupdf.open()
        _text_page(upright, f"Rotation {rotation}")
        stored_size = A4 if rotation in (0, 180) else (A4[1], A4[0])
        page = document.new_page(width=stored_size[0], height=stored_size[1])
        page.show_pdf_page(page.rect, upright, 0, rotate=rotation)
        page.set_rotation(rotation)
        upright.close()
    document.save(str(path))
    document.close()

    # Guard the fixture itself: as displayed, each heading is horizontal and near the top left.
    check = pymupdf.open(str(path))
    for index, rotation in enumerate((0, 90, 180, 270)):
        page = check[index]
        assert page.rotation == rotation and abs(page.rect.width - A4[0]) < 0.5
        heading = pymupdf.Rect(page.search_for(f"Rotation {rotation}")[0]) * page.rotation_matrix
        heading.normalize()
        assert heading.x0 < 100 and heading.y0 < 100 and heading.width > heading.height * 3, (rotation, heading)
    check.close()
    return path


@pytest.fixture(scope="session")
def form_pdf(samples: Path) -> Path:
    path = samples / "form.pdf"
    document = pymupdf.open()
    page = document.new_page(width=A4[0], height=A4[1])
    page.insert_text((72, 70), "Registration form", fontsize=18)

    def add(kind: int, name: str, rect: tuple[float, float, float, float], **extra: Any) -> None:
        widget = pymupdf.Widget()
        widget.field_type = kind
        widget.field_name = name
        widget.rect = pymupdf.Rect(rect)
        for key, value in extra.items():
            setattr(widget, key, value)
        page.add_widget(widget)

    page.insert_text((72, 112), "Full name", fontsize=11)
    add(pymupdf.PDF_WIDGET_TYPE_TEXT, "full_name", (180, 98, 420, 118), field_value="")
    page.insert_text((72, 152), "Notes", fontsize=11)
    add(pymupdf.PDF_WIDGET_TYPE_TEXT, "notes", (180, 138, 420, 198), field_flags=pymupdf.PDF_TX_FIELD_IS_MULTILINE)
    page.insert_text((72, 232), "Subscribe", fontsize=11)
    add(pymupdf.PDF_WIDGET_TYPE_CHECKBOX, "subscribe", (180, 220, 194, 234), field_value=False)
    page.insert_text((72, 272), "Country", fontsize=11)
    add(pymupdf.PDF_WIDGET_TYPE_COMBOBOX, "country", (180, 258, 320, 278), choice_values=["Norway", "Spain", "Japan"], field_value="Norway")
    page.insert_text((72, 312), "Locked", fontsize=11)
    add(pymupdf.PDF_WIDGET_TYPE_TEXT, "locked", (180, 298, 420, 318), field_value="fixed", field_flags=pymupdf.PDF_FIELD_IS_READ_ONLY)
    page.insert_text((72, 352), "Plan", fontsize=11)
    page.insert_text((200, 352), "Basic", fontsize=11)
    page.insert_text((290, 352), "Pro", fontsize=11)
    staged = samples / "form-without-radio.pdf"
    document.save(str(staged))
    document.close()
    _add_radio_group(staged, path, "plan", {"basic": (180, 340, 194, 354), "pro": (270, 340, 284, 354)})
    return path


def _add_radio_group(source: Path, target: Path, name: str, buttons: dict[str, tuple[float, float, float, float]]) -> None:
    """Append a standard radio button group (one field, one widget per choice) with qpdf."""
    with pikepdf.open(source) as pdf:
        page = pdf.pages[0]
        height = float(page.MediaBox[3])

        def appearance(selected: bool) -> pikepdf.Stream:
            ring = b"0.3 w 0 G 1 1 12 12 re S"
            dot = b" 0 g 4 4 6 6 re f" if selected else b""
            return pdf.make_stream(ring + dot, Type=pikepdf.Name.XObject, Subtype=pikepdf.Name.Form, BBox=[0, 0, 14, 14])

        group = pdf.make_indirect(pikepdf.Dictionary(FT=pikepdf.Name.Btn, Ff=(1 << 15) | (1 << 14), T=name, V=pikepdf.Name.Off, Kids=pikepdf.Array()))
        for state, (left, top, right, bottom) in buttons.items():
            states = pikepdf.Dictionary()
            states[f"/{state}"] = appearance(True)
            states["/Off"] = appearance(False)
            widget = pdf.make_indirect(
                pikepdf.Dictionary(
                    Type=pikepdf.Name.Annot,
                    Subtype=pikepdf.Name.Widget,
                    Parent=group,
                    Rect=[left, height - bottom, right, height - top],
                    P=page.obj,
                    F=4,
                    AS=pikepdf.Name.Off,
                    AP=pikepdf.Dictionary(N=states),
                )
            )
            group.Kids.append(widget)
            page.Annots.append(widget)
        pdf.Root.AcroForm.Fields.append(group)
        pdf.save(target)


@pytest.fixture(scope="session")
def annotated_pdf(samples: Path) -> Path:
    path = samples / "annotated.pdf"
    document = pymupdf.open()
    page = _text_page(document, "Annotated page")
    hits = page.search_for("Quarterly revenue")
    page.add_highlight_annot(hits)
    page.add_freetext_annot(pymupdf.Rect(72, 400, 300, 440), "Reviewer comment", fontsize=12)
    page.add_text_annot((400, 90), "Sticky note text")
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def table_pdf(samples: Path) -> Path:
    path = samples / "invoice-table.pdf"
    document = pymupdf.open()
    page = document.new_page(width=A4[0], height=A4[1])
    page.insert_text((72, 80), "Invoice 2026-0042", fontsize=18)
    rows = [["Item", "Quantity", "Unit price", "Total"], ["Paper A4", "12", "4.50", "54.00"], ["Toner", "3", "1,250.00", "3,750.00"], ["Staples", "40", "0.75", "30.00"]]
    left, top, column_width, row_height = 72.0, 120.0, 110.0, 24.0
    for row_index, row in enumerate(rows):
        for column_index, value in enumerate(row):
            cell = pymupdf.Rect(left + column_index * column_width, top + row_index * row_height, left + (column_index + 1) * column_width, top + (row_index + 1) * row_height)
            page.draw_rect(cell, color=(0, 0, 0), width=0.7)
            page.insert_text((cell.x0 + 6, cell.y0 + 16), value, fontsize=10)
    document.save(str(path))
    document.close()
    return path


@pytest.fixture(scope="session")
def sensitive_pdf(samples: Path) -> Path:
    path = samples / "customer-letter.pdf"
    document = pymupdf.open()
    page = document.new_page(width=A4[0], height=A4[1])
    lines = [
        "Customer record - CONFIDENTIAL",
        "Name: Dana Whitfield",
        "Email: dana.whitfield@example.com",
        "Phone: +1 415-555-0134",
        "Card: 4111 1111 1111 1111",
        "SSN: 123-45-6789",
        "Order total: 1,280.00",
        "Not a card: 1234 5678 9012 3456",
    ]
    for index, line in enumerate(lines):
        page.insert_text((72, 90 + index * 28), line, fontsize=13)
    page.insert_image(pymupdf.Rect(72, 360, 272, 510), stream=_photo(400, 300, 99))
    document.set_metadata({"title": "Customer record", "author": "CRM export"})
    document.save(str(path))
    document.close()
    return path


# --------------------------------------------------------------------------- other inputs


@pytest.fixture(scope="session")
def images(samples: Path) -> dict[str, Path]:
    folder = samples / "images"
    folder.mkdir()
    result: dict[str, Path] = {}

    landscape = Image.new("RGB", (1200, 800), (30, 90, 200))
    ImageDraw.Draw(landscape).rectangle((0, 0, 400, 800), fill=(240, 60, 60))
    result["jpg"] = folder / "landscape.jpg"
    landscape.save(result["jpg"], quality=90, dpi=(150, 150))

    # Stored sideways with an EXIF flag saying "rotate 90 degrees clockwise to view".
    sideways = Image.new("RGB", (800, 600), (255, 255, 255))
    ImageDraw.Draw(sideways).rectangle((0, 0, 800, 150), fill=(20, 160, 60))
    exif = Image.Exif()
    exif[0x0112] = 6
    result["exif"] = folder / "phone-photo.jpg"
    sideways.save(result["exif"], quality=90, exif=exif)

    transparent = Image.new("RGBA", (500, 500), (0, 0, 0, 0))
    ImageDraw.Draw(transparent).ellipse((50, 50, 450, 450), fill=(255, 140, 0, 255))
    result["png"] = folder / "logo.png"
    transparent.save(result["png"])

    result["gif"] = folder / "banner.gif"
    Image.new("P", (300, 120), 3).save(result["gif"])

    result["webp"] = folder / "picture.webp"
    Image.new("RGB", (640, 480), (90, 30, 140)).save(result["webp"], quality=80)

    frames = [Image.new("L", (600, 800), shade) for shade in (255, 180, 90)]
    result["tiff"] = folder / "fax.tiff"
    frames[0].save(result["tiff"], save_all=True, append_images=frames[1:], dpi=(200, 200))

    result["broken"] = folder / "broken.jpg"
    result["broken"].write_bytes(result["jpg"].read_bytes()[:900])
    return result


@pytest.fixture(scope="session")
def signature_png(samples: Path) -> Path:
    path = samples / "signature.png"
    image = Image.new("RGBA", (400, 160), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.line([(20, 120), (90, 30), (150, 130), (230, 40), (380, 110)], fill=(10, 20, 120, 255), width=6)
    image.save(path)
    return path


@pytest.fixture(scope="session")
def docx_file(samples: Path, images: dict[str, Path]) -> Path:
    from docx import Document
    from docx.shared import Inches

    path = samples / "proposal.docx"
    document = Document()
    document.add_heading("Project Proposal", level=1)
    document.add_paragraph("This proposal describes the Zephyr initiative and its expected outcome.")
    paragraph = document.add_paragraph("Budget summary with ")
    paragraph.add_run("bold emphasis").bold = True
    table = document.add_table(rows=3, cols=2)
    table.style = "Table Grid"
    for row_index, (label, value) in enumerate([("Phase", "Cost"), ("Design", "12000"), ("Build", "48000")]):
        table.cell(row_index, 0).text = label
        table.cell(row_index, 1).text = value
    document.add_picture(str(images["jpg"]), width=Inches(3))
    document.add_page_break()
    document.add_heading("Second page", level=2)
    document.add_paragraph("Closing remarks about the Zephyr initiative.")
    document.save(str(path))
    return path


@pytest.fixture(scope="session")
def xlsx_file(samples: Path) -> Path:
    import openpyxl
    from openpyxl.styles import Font, PatternFill

    path = samples / "budget.xlsx"
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "Budget"
    sheet.append(["Department", "Q1", "Q2", "Growth"])
    sheet.append(["Engineering", 125000, 131500.5, 0.052])
    sheet.append(["Marketing", 48000, 52250.25, 0.0885])
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="FFD9E1F2")
    sheet["D2"].number_format = "0.0%"
    sheet["D3"].number_format = "0.0%"
    for column in "ABCD":
        sheet.column_dimensions[column].width = 16
    sheet.merge_cells("A5:D5")
    sheet["A5"] = "Figures are provisional"
    second = workbook.create_sheet("Headcount")
    second.append(["Team", "People"])
    second.append(["Platform", 14])
    workbook.save(str(path))
    return path


@pytest.fixture(scope="session")
def csv_file(samples: Path) -> Path:
    path = samples / "contacts.csv"
    path.write_text("name;city;score\nÅsa Lindqvist;Göteborg;91\nJosé Pérez;Sevilla;78\n", encoding="utf-8")
    return path


@pytest.fixture(scope="session")
def pptx_file(samples: Path, images: dict[str, Path]) -> Path:
    from pptx import Presentation
    from pptx.util import Inches

    path = samples / "kickoff.pptx"
    presentation = Presentation()
    title = presentation.slides.add_slide(presentation.slide_layouts[0])
    title.shapes.title.text = "Kickoff Meeting"
    title.placeholders[1].text = "Orion programme"
    bullets = presentation.slides.add_slide(presentation.slide_layouts[1])
    bullets.shapes.title.text = "Agenda"
    body = bullets.placeholders[1].text_frame
    body.text = "Goals for the quarter"
    body.add_paragraph().text = "Milestones and owners"
    picture = presentation.slides.add_slide(presentation.slide_layouts[6])
    picture.shapes.add_picture(str(images["jpg"]), Inches(1), Inches(1), width=Inches(4))
    presentation.save(str(path))
    return path


@pytest.fixture(scope="session")
def epub_file(samples: Path) -> Path:
    path = samples / "novella.epub"
    chapters = {
        "chapter1.xhtml": "<h1>Chapter One</h1>" + "<p>The lighthouse keeper counted the ships each evening.</p>" * 40,
        "chapter2.xhtml": "<h1>Chapter Two</h1>" + "<p>By morning the harbour was silent and the fog had lifted.</p>" * 40,
    }
    manifest = "".join(f'<item id="c{index}" href="{name}" media-type="application/xhtml+xml"/>' for index, name in enumerate(chapters, 1))
    spine = "".join(f'<itemref idref="c{index}"/>' for index in range(1, len(chapters) + 1))
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        archive.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
            '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        archive.writestr(
            "OEBPS/content.opf",
            '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">'
            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:12345678-1234-1234-1234-123456789abc</dc:identifier>'
            "<dc:title>The Lighthouse</dc:title><dc:creator>Mara Voss</dc:creator><dc:language>en</dc:language></metadata>"
            f'<manifest>{manifest}<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest>'
            f"<spine>{spine}</spine></package>",
        )
        archive.writestr(
            "OEBPS/nav.xhtml",
            '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>'
            '<body><nav epub:type="toc"><ol><li><a href="chapter1.xhtml">Chapter One</a></li><li><a href="chapter2.xhtml">Chapter Two</a></li></ol></nav></body></html>',
        )
        for name, body in chapters.items():
            archive.writestr(
                f"OEBPS/{name}",
                f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>{name}</title></head><body>{body}</body></html>',
            )
    return path


@pytest.fixture(scope="session")
def txt_file(samples: Path) -> Path:
    path = samples / "notes.txt"
    lines = ["Meeting notes", "", "A very long line that must wrap: " + "word " * 120, "\tIndented with a tab", "Кириллица and 日本語 and Ελληνικά", "Before the break\fAfter the break"]
    lines += [f"Line number {number}" for number in range(1, 140)]
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


@pytest.fixture(scope="session")
def html_file(samples: Path) -> Path:
    path = samples / "page.html"
    path.write_text(
        "<!DOCTYPE html><html><head><title>Sample</title><style>h1{color:#234}</style></head><body><h1>Release notes</h1>"
        "<p>Version 4.2 ships the Kestrel renderer.</p><table><tr><th>Area</th><th>Status</th></tr><tr><td>Export</td><td>Done</td></tr></table>"
        "<script>document.title='should not appear in output';</script></body></html>",
        encoding="utf-8",
    )
    return path


@pytest.fixture(scope="session")
def certificate(samples: Path) -> dict[str, Any]:
    """A self-signed test identity in PKCS#12 form, plus its PEM certificate for validation."""
    from datetime import datetime, timedelta, timezone

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Paperloom Test Signer"), x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Paperloom QA")])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(True, True, False, False, False, False, False, False, False), critical=True)
        .sign(key, hashes.SHA256())
    )
    p12 = samples / "signer.p12"
    p12.write_bytes(pkcs12.serialize_key_and_certificates(b"signer", key, cert, None, serialization.BestAvailableEncryption(b"p12pass")))
    pem = samples / "signer.pem"
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return {"p12": p12, "pem": pem, "password": "p12pass"}
