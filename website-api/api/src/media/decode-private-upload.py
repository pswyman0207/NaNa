"""Bounded private stdin decoder. No filesystem image, provider, transformation or raw diagnostic."""
import hashlib
import io
import json
import sys
import warnings
from PIL import Image, ImageFile, __version__

Image.MAX_IMAGE_PIXELS = 4096 * 4096
ImageFile.LOAD_TRUNCATED_IMAGES = False
warnings.simplefilter('error', Image.DecompressionBombWarning)
try:
    raw = sys.stdin.buffer.read(5242881)
    if not 0 < len(raw) <= 5242880:
        raise ValueError()
    with Image.open(io.BytesIO(raw)) as image:
        if image.format not in ('PNG', 'JPEG', 'WEBP') or getattr(image, 'n_frames', 1) != 1:
            raise ValueError()
        if not 1 <= image.width <= 4096 or not 1 <= image.height <= 4096:
            raise ValueError()
        fmt, width, height = image.format, image.width, image.height
        image.verify()
    with Image.open(io.BytesIO(raw)) as image:
        image.load()
    result = {'mime': {'PNG': 'image/png', 'JPEG': 'image/jpeg', 'WEBP': 'image/webp'}[fmt],
              'width': width, 'height': height, 'contentHash': hashlib.sha256(raw).hexdigest(),
              'decoderVersion': 'Pillow-' + __version__}
    sys.stdout.write(json.dumps(result, separators=(',', ':')))
except Exception:
    sys.exit(2)
