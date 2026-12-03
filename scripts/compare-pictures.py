"""How far apart pairs of picture files are, pixel by pixel.

    engine/.venv/Scripts/python scripts/compare-pictures.py pairs.json

`pairs.json` is a list of [first file, second file]. Prints one line of JSON: for every pair the
size of the pictures, the largest difference of any colour of any pixel (of 255), the mean
difference, and the share of the pixels that differ at all. Used by
scripts/make-engine-reference.mjs to check that the pictures of the WebAssembly engine show what
those of the native engine show. A development tool: Pillow is not part of the product.
"""

import json
import sys

from PIL import Image, ImageChops, ImageStat

results = []
for first, second in json.load(open(sys.argv[1], encoding="utf-8")):
    with Image.open(first) as one, Image.open(second) as other:
        if one.size != other.size or one.mode != other.mode:
            results.append({"same": False, "reason": f"{one.size} {one.mode} against {other.size} {other.mode}"})
            continue
        mode = "RGBA" if "A" in one.mode else "RGB"
        difference = ImageChops.difference(one.convert(mode), other.convert(mode))
        bands = difference.getextrema()
        largest = max(high for _, high in (bands if isinstance(bands[0], tuple) else [bands]))
        histogram = difference.convert("L").histogram()
        results.append(
            {
                "same": True,
                "width": one.width,
                "height": one.height,
                "largest": largest,
                "mean": round(sum(ImageStat.Stat(difference).mean) / len(mode), 5),
                "differing": round(sum(histogram[1:]) / (one.width * one.height), 6),
            }
        )
print(json.dumps(results))
