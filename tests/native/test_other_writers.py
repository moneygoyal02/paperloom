"""Files that other programs protected: the tools have to open what visitors bring.

The other tests protect their samples with qpdf (pikepdf). Step 2b of phase 2 found, in a browser
test with files MuPDF had written, that the local engine could not open such a file at all: MuPDF
writes the description of the protection into the trailer of the file, where the PDF library of
the local engine did not look (local-engine/crates/core/src/trailer.rs). These tests hold both
engines to the same behaviour for files from MuPDF and, where it is installed, Ghostscript.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pikepdf
import pymupdf
import pytest

from conftest import page_count, page_texts

OPEN_PASSWORD = "s3cret!"
OWNER_PASSWORD = "0wner!"

MUPDF_KINDS = {
    "aes256": {"encryption": pymupdf.PDF_ENCRYPT_AES_256},
    "aes256-object-streams": {"encryption": pymupdf.PDF_ENCRYPT_AES_256, "use_objstms": 1},
    "aes128": {"encryption": pymupdf.PDF_ENCRYPT_AES_128},
    "rc4-128": {"encryption": pymupdf.PDF_ENCRYPT_RC4_128},
}


@pytest.fixture(scope="session", params=list(MUPDF_KINDS))
def mupdf_locked(request: pytest.FixtureRequest, samples: Path, text_pdf: Path) -> Path:
    path = samples / f"locked-by-mupdf-{request.param}.pdf"
    document = pymupdf.open(str(text_pdf))
    document.save(str(path), user_pw=OPEN_PASSWORD, owner_pw=OWNER_PASSWORD, **MUPDF_KINDS[request.param])
    document.close()
    # What sets these files apart: the dictionary stands in the trailer itself, not in an object.
    raw = path.read_bytes()
    assert b"/Encrypt<<" in raw or b"/Encrypt <<" in raw
    return path


@pytest.fixture(scope="session")
def ghostscript_locked(samples: Path, text_pdf: Path, host_env: dict) -> Path:
    if not host_env["ghostscript"]:
        pytest.skip("Ghostscript is not installed")
    path = samples / "locked-by-ghostscript.pdf"
    subprocess.run(
        [
            host_env["ghostscript"],
            "-q",
            "-dNOPAUSE",
            "-dBATCH",
            "-sDEVICE=pdfwrite",
            f"-sOwnerPassword={OWNER_PASSWORD}",
            f"-sUserPassword={OPEN_PASSWORD}",
            "-dEncryptionR=3",
            "-dKeyLength=128",
            f"-sOutputFile={path}",
            str(text_pdf),
        ],
        check=True,
    )
    return path


def test_unlock_opens_a_file_mupdf_protected(run, mupdf_locked):
    assert run.fails("unlock-pdf", [mupdf_locked]).code == "PASSWORD_REQUIRED"
    assert run.fails("unlock-pdf", [mupdf_locked], passwords={0: "guess"}).code == "WRONG_PASSWORD"
    for password in (OPEN_PASSWORD, OWNER_PASSWORD):
        result = run.run("unlock-pdf", [mupdf_locked], passwords={0: password})
        with pikepdf.open(result.path) as pdf:
            assert not pdf.is_encrypted and len(pdf.pages) == 3
        assert "Alpha page 3" in page_texts(result.path)[2]


def test_editing_a_file_mupdf_protected_keeps_it_protected(run, mupdf_locked):
    result = run.run("rotate-pdf", [mupdf_locked], {"angle": 90}, passwords={0: OPEN_PASSWORD})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(result.path)
    with pikepdf.open(result.path, password=OPEN_PASSWORD) as pdf:
        assert pdf.is_encrypted and len(pdf.pages) == 3
        assert all(int(page.obj.get("/Rotate", 0)) == 90 for page in pdf.pages)
    assert "Alpha page 2" in page_texts(result.path, OPEN_PASSWORD)[1]
    assert any("protected" in note for note in result.notes)


def test_merge_takes_files_from_several_writers(run, text_pdf, encrypted_pdf, mupdf_locked):
    result = run.run("merge-pdf", [text_pdf, encrypted_pdf, mupdf_locked], passwords={1: OPEN_PASSWORD, 2: OPEN_PASSWORD})
    with pikepdf.open(result.path) as pdf:
        assert not pdf.is_encrypted
    assert page_count(result.path) == 9
    assert "Alpha page 1" in page_texts(result.path)[6]


def test_protect_replaces_the_password_of_a_file_mupdf_protected(run, mupdf_locked):
    assert run.fails("protect-pdf", [mupdf_locked], {"password": "new-secret"}).code == "PASSWORD_REQUIRED"
    replaced = run.run("protect-pdf", [mupdf_locked], {"password": "new-secret"}, passwords={0: OPEN_PASSWORD})
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(replaced.path, password=OPEN_PASSWORD)
    with pikepdf.open(replaced.path, password="new-secret") as pdf:
        assert pdf.encryption.R == 6 and len(pdf.pages) == 3


def test_unlock_opens_a_file_ghostscript_protected(run, ghostscript_locked):
    assert run.fails("unlock-pdf", [ghostscript_locked]).code == "PASSWORD_REQUIRED"
    result = run.run("unlock-pdf", [ghostscript_locked], passwords={0: OPEN_PASSWORD})
    with pikepdf.open(result.path) as pdf:
        assert not pdf.is_encrypted and len(pdf.pages) == 3
    assert "Alpha page 1" in page_texts(result.path)[0]
