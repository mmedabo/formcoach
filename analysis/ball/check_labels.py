"""
Draw COCO boxes on a sample of frames, in one contact sheet, to check labels by eye.
Works for DART labels and for synthetic labels.

Usage:
    python check_labels.py --images frames/ --coco annotations.json --n 50 --out sheet.jpg
Needs Pillow.
"""

import argparse
import json
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw


def sheet(images_dir, coco_path, n, out, tile_w, seed):
    coco = json.loads(Path(coco_path).read_text())
    boxes = {}
    for a in coco["annotations"]:
        boxes.setdefault(a["image_id"], []).append(a["bbox"])
    ims = coco["images"]
    ims = random.Random(seed).sample(ims, min(n, len(ims)))
    cols = math.ceil(math.sqrt(len(ims)))
    tiles = []
    for im in ims:
        t = Image.open(Path(images_dir) / im["file_name"]).convert("RGB")
        d = ImageDraw.Draw(t)
        for x, y, w, h in boxes.get(im["id"], []):
            d.rectangle([x - 3, y - 3, x + w + 3, y + h + 3], outline=(255, 0, 255), width=2)   # drawn outside the box, so the ball stays visible
        d.text((4, 4), im["file_name"] + ("" if im["id"] in boxes else "  (no ball)"), fill=(255, 255, 255))
        s = tile_w / t.width
        tiles.append(t.resize((tile_w, round(t.height * s))))
    th = max(t.height for t in tiles)
    out_im = Image.new("RGB", (cols * tile_w, math.ceil(len(tiles) / cols) * th))
    for i, t in enumerate(tiles):
        out_im.paste(t, ((i % cols) * tile_w, (i // cols) * th))
    out_im.save(out, quality=90)
    print(f"{out}: {len(tiles)} frames")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="COCO boxes -> contact sheet")
    ap.add_argument("--images", required=True)
    ap.add_argument("--coco", required=True)
    ap.add_argument("--n", type=int, default=50)
    ap.add_argument("--out", default="sheet.jpg")
    ap.add_argument("--tile", type=int, default=480, help="tile width, pixels")
    ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args()
    sheet(a.images, a.coco, a.n, a.out, a.tile, a.seed)
