"""ALY-14 upload head-crop helper (YuNet). Offline + candidate for API decoder venv.

Rectangle crop of head (五官 + 頭頂/下巴 + 多數頭髮, 唔截身體), matching the
2026-11-27 official TEMPLATE head-crop standard. Derived from NANAPC
face_crop_prepass.py + measured pads vs approved 8883 natural14 head crop.

Protocol (API candidate):
  stdin: raw image bytes (png/jpeg/webp), 1..5_242_880
  stdout: PNG bytes of crop
  stderr: one JSON object (ascii) with meta; on failure exit 2 and stderr JSON has error

Does not touch live DB, Render, or WhatsApp.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageFile

Image.MAX_IMAGE_PIXELS = 4096 * 4096
ImageFile.LOAD_TRUNCATED_IMAGES = False

# Measured on approved cleanref_8883_natural14_head_crop vs YuNet box on gallery full.
PAD_LEFT_FRAC = 0.85
PAD_RIGHT_FRAC = 0.95
PAD_TOP_FRAC = 0.75
PAD_BOTTOM_FRAC = 0.42
SCORE_TH = 0.6
MAX_SIDE = 1024
MAX_BYTES = 5_242_880
METHOD = "yunet_head_rect_v1"


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def fail(code: str, **extra) -> None:
    rec = {"ok": False, "error": code, "method": METHOD, **extra}
    sys.stderr.write(json.dumps(rec, separators=(",", ":")) + "\n")
    raise SystemExit(2)


def load_bgr(raw: bytes):
    if not 1 <= len(raw) <= MAX_BYTES:
        fail("BODY_TOO_LARGE_OR_EMPTY", byteSize=len(raw))
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in ("PNG", "JPEG", "WEBP") or getattr(im, "n_frames", 1) != 1:
                fail("INVALID_IMAGE")
            if not 1 <= im.width <= 4096 or not 1 <= im.height <= 4096:
                fail("INVALID_IMAGE")
            im.load()
            rgb = im.convert("RGB")
            arr = np.array(rgb)
    except SystemExit:
        raise
    except Exception:
        fail("INVALID_IMAGE")
    bgr = arr[:, :, ::-1].copy()
    return bgr, arr.shape[1], arr.shape[0]


def detect_face(bgr, model: Path):
    h, w = bgr.shape[:2]
    if not model.is_file():
        fail("FACE_MODEL_MISSING")
    det = cv2.FaceDetectorYN_create(str(model), "", (w, h), SCORE_TH, 0.3, 5000)
    det.setInputSize((w, h))
    _, faces = det.detect(bgr)
    if faces is None or len(faces) == 0:
        return None
    faces = sorted(faces, key=lambda f: float(f[-1]), reverse=True)
    f = faces[0]
    x, y, fw, fh = map(float, f[:4])
    score = float(f[-1])
    if fw < 8 or fh < 8:
        return None
    area_frac = (fw * fh) / (w * h)
    if area_frac < 0.005 or area_frac > 0.92:
        return None
    return {
        "box": [x, y, fw, fh],
        "score": score,
        "image_w": w,
        "image_h": h,
        "box_area_frac": area_frac,
        "face_count": int(len(faces)),
    }


def head_xyxy(face_box, image_w, image_h):
    x, y, fw, fh = face_box
    x0 = x - PAD_LEFT_FRAC * fw
    x1 = x + fw + PAD_RIGHT_FRAC * fw
    y0 = y - PAD_TOP_FRAC * fh
    y1 = y + fh + PAD_BOTTOM_FRAC * fh
    # Clamp to source (source may already clip crown — Wyman accepted that limit).
    x0i = int(max(0, round(x0)))
    y0i = int(max(0, round(y0)))
    x1i = int(min(image_w, round(x1)))
    y1i = int(min(image_h, round(y1)))
    if x1i - x0i < 16 or y1i - y0i < 16:
        return None
    return [x0i, y0i, x1i, y1i]


def encode_png(bgr) -> bytes:
    h, w = bgr.shape[:2]
    side = max(h, w)
    if side > MAX_SIDE:
        scale = MAX_SIDE / side
        bgr = cv2.resize(
            bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    ok, buf = cv2.imencode(".png", bgr)
    if not ok:
        fail("PNG_ENCODE_FAILED")
    data = buf.tobytes()
    if not 33 <= len(data) <= MAX_BYTES:
        fail("PNG_ENCODE_FAILED", byteSize=len(data))
    return data


def crop_bytes(raw: bytes, model: Path) -> tuple[bytes, dict]:
    bgr, w, h = load_bgr(raw)
    face = detect_face(bgr, model)
    if face is None:
        fail("FACE_NOT_DETECTED", width=w, height=h)
    xyxy = head_xyxy(face["box"], w, h)
    if xyxy is None:
        fail("EMPTY_CROP", face=face)
    x0, y0, x1, y1 = xyxy
    crop = bgr[y0:y1, x0:x1]
    if crop.size == 0:
        fail("EMPTY_CROP")
    # Reject crops that are still almost the full frame (no meaningful cut).
    if (x1 - x0) * (y1 - y0) > 0.92 * w * h and max(w, h) > 640:
        fail("CROP_TOO_LARGE", face=face, xyxy=xyxy)
    png = encode_png(crop)
    ch, cw = crop.shape[:2]
    # After possible resize:
    out = cv2.imdecode(np.frombuffer(png, dtype=np.uint8), cv2.IMREAD_COLOR)
    oh, ow = out.shape[:2]
    meta = {
        "ok": True,
        "method": METHOD,
        "mime": "image/png",
        "width": ow,
        "height": oh,
        "byteSize": len(png),
        "contentHash": sha256(png),
        "sourceWidth": w,
        "sourceHeight": h,
        "sourceSha256": sha256(raw),
        "face": face,
        "crop_xyxy": xyxy,
        "pads": {
            "left": PAD_LEFT_FRAC,
            "right": PAD_RIGHT_FRAC,
            "top": PAD_TOP_FRAC,
            "bottom": PAD_BOTTOM_FRAC,
        },
        "maxSide": MAX_SIDE,
    }
    return png, meta


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", type=Path, required=True)
    ap.add_argument("--src", type=Path, help="If set, read file instead of stdin")
    ap.add_argument("--dst", type=Path, help="If set, write PNG here; else stdout")
    ap.add_argument("--meta", type=Path, help="Optional meta JSON path")
    args = ap.parse_args(argv)
    raw = args.src.read_bytes() if args.src else sys.stdin.buffer.read(MAX_BYTES + 1)
    try:
        png, meta = crop_bytes(raw, args.model)
    except SystemExit:
        raise
    except Exception:
        fail("CROP_UNCAUGHT")
    sys.stderr.write(json.dumps(meta, separators=(",", ":")) + "\n")
    if args.meta:
        args.meta.parent.mkdir(parents=True, exist_ok=True)
        args.meta.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    if args.dst:
        args.dst.parent.mkdir(parents=True, exist_ok=True)
        args.dst.write_bytes(png)
    else:
        sys.stdout.buffer.write(png)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception:
        fail("CROP_UNCAUGHT")
