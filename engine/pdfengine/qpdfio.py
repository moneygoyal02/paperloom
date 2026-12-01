"""Opening PDFs with qpdf (pikepdf) using the engine's error vocabulary."""

from __future__ import annotations

import pikepdf

from .core import EngineError, InputFile


def open_qpdf(source: InputFile) -> pikepdf.Pdf:
    try:
        return pikepdf.open(source.path, password=source.password or "")
    except pikepdf.PasswordError:
        if source.password:
            raise EngineError("WRONG_PASSWORD", f"The password for “{source.name}” is not correct.", file=source.name, index=source.index) from None
        raise EngineError(
            "PASSWORD_REQUIRED",
            f"“{source.name}” is password protected. Enter its password to continue.",
            file=source.name,
            index=source.index,
        ) from None
    except Exception:
        raise EngineError(
            "CORRUPT_FILE",
            f"“{source.name}” could not be opened. The file is damaged or is not a real PDF. Try the Repair PDF tool.",
            file=source.name,
            index=source.index,
        ) from None
