"""Looks at a presentation of the browser tests with python-pptx, which had no part in writing it.

    python tests/ui/check_pptx.py <file> [folder]

Python's zipfile reads the archive and checks every part of it; python-pptx reads the
presentation and Pillow the pictures in it. Prints one JSON object:

``bad``        the first part of the archive that is damaged, or nothing
``slide``      the width and the height of a slide, in points
``slides``     for every slide: ``shapes`` (how many things lie on it), ``texts`` (what its
               text boxes say - a slide of this tool has none) and ``pictures``, each with its
               ``box`` (left, top, width, height in points), its ``format`` as Pillow reads it,
               its ``pixels`` and the ``dpi`` it states
With ``folder``, the pictures are written there as ``slide-<number>.<format>`` and the entry of
each names its ``file``: what another renderer makes of the page can then be laid beside it.
"""

from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path

from PIL import Image
from pptx import Presentation
from pptx.util import Emu

POINT = 12700  # English Metric Units


def points(value: int | None) -> float:
    return round(Emu(value or 0) / POINT, 2)


def main() -> None:
    path = Path(sys.argv[1])
    folder = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    found: dict[str, object] = {}
    with zipfile.ZipFile(path) as archive:
        found["bad"] = archive.testzip()
        found["parts"] = len(archive.infolist())
    presentation = Presentation(str(path))
    found["slide"] = [points(presentation.slide_width), points(presentation.slide_height)]
    slides = []
    for number, slide in enumerate(presentation.slides, start=1):
        pictures = []
        texts = []
        for shape in slide.shapes:
            if shape.has_text_frame and shape.text_frame.text.strip():
                texts.append(shape.text_frame.text.strip())
            if shape.shape_type is None or not hasattr(shape, "image"):
                continue
            data = shape.image.blob
            with Image.open(io.BytesIO(data)) as image:
                image.load()
                entry: dict[str, object] = {
                    "box": [points(shape.left), points(shape.top), points(shape.width), points(shape.height)],
                    "format": image.format,
                    "pixels": [image.width, image.height],
                    "dpi": [round(float(value)) for value in image.info.get("dpi", (0, 0))],
                    "bytes": len(data),
                }
            if folder is not None:
                folder.mkdir(parents=True, exist_ok=True)
                target = folder / f"slide-{number}.{'jpg' if entry['format'] == 'JPEG' else 'png'}"
                target.write_bytes(data)
                entry["file"] = str(target)
            pictures.append(entry)
        slides.append({"shapes": len(slide.shapes), "texts": texts, "pictures": pictures})
    found["slides"] = slides
    print(json.dumps(found))


if __name__ == "__main__":
    main()
