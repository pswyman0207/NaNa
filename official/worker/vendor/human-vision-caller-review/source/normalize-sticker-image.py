"""Sticker variant of normalize-human-image.py (first frame of animated WEBP). Private bounded pixel pipe. Never discovers or writes an image file.
Plan C: no pre-vision self-resize; pass-through to OpenAI terra within provider docs:
https://platform.openai.com/docs/guides/images-vision
— total request payload up to 512 MB; PNG/JPEG/WEBP/non-animated GIF; max dimension 65535 px.
"""
import sys, io, json, struct, hashlib, warnings
from PIL import Image, ImageOps, __version__

# OpenAI vision: max edge 65535; request payload <= 512 MB. No local 5MB/768/4096 self-cap.
OPENAI_MAX_BYTES = 512 * 1024 * 1024
OPENAI_MAX_EDGE = 65535

def run():
    raw = sys.stdin.buffer.read(OPENAI_MAX_BYTES + 1)
    if not 0 < len(raw) <= OPENAI_MAX_BYTES:
        raise ValueError()
    warnings.simplefilter('error', Image.DecompressionBombWarning)
    # Provider rejects oversized images; do not self-narrow below OpenAI's edge limit.
    Image.MAX_IMAGE_PIXELS = OPENAI_MAX_EDGE * OPENAI_MAX_EDGE
    with Image.open(io.BytesIO(raw)) as source:
        # OpenAI accepts PNG/JPEG/WEBP/non-animated GIF. Reject animated.
        # Sticker variant: WhatsApp stickers are WEBP (static or animated). Animated -> first frame only.
        if source.format != 'WEBP' or getattr(source, 'n_frames', 1) < 1 or not all(1 <= n <= OPENAI_MAX_EDGE for n in source.size):
            raise ValueError()
        source.seek(0)
        source.load()
        rgba = ImageOps.exif_transpose(source).convert('RGBA')
        rgb = Image.alpha_composite(Image.new('RGBA', rgba.size, (255, 255, 255, 255)), rgba).convert('RGB')
        # Plan C / private NaNa: NO pre-vision resize (removed 2048/768 downscale).
        clean = Image.frombytes('RGB', rgb.size, rgb.tobytes())
        out = io.BytesIO()
        clean.save(out, format='PNG', optimize=False, compress_level=9)
        normalized = out.getvalue()
        if not 0 < len(normalized) <= OPENAI_MAX_BYTES:
            raise ValueError()
        position = 8
        while position < len(normalized):
            size = struct.unpack('>I', normalized[position:position+4])[0]
            if normalized[position+4:position+8] not in (b'IHDR', b'IDAT', b'IEND'):
                raise ValueError()
            position += size + 12
        if position != len(normalized):
            raise ValueError()
        meta = json.dumps({'decoderVersion':'Pillow-'+__version__, 'width':rgb.width, 'height':rgb.height, 'originalHash':hashlib.sha256(raw).hexdigest(), 'normalizedHash':hashlib.sha256(normalized).hexdigest()}, separators=(',', ':')).encode('ascii')
        sys.stdout.buffer.write(struct.pack('<I', len(meta)) + meta + normalized)
        sys.stdout.buffer.flush()

try:
    run()
except Exception:
    sys.stderr.write('VISION_IMAGE_INVALID\n')
    sys.exit(1)
