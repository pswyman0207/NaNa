from pathlib import Path
import hashlib,json
root=Path('/app')
exe=Path('/opt/nana-decoder/bin/python')
helper=root/'src/media/decode-private-upload.py'
if not exe.is_file()or exe.is_symlink()or not helper.is_file()or helper.is_symlink():raise SystemExit('DECODER_IMAGE_BUILD_REFUSED')
import PIL
if PIL.__version__!='12.3.0':raise SystemExit('DECODER_VERSION_REFUSED')
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
(root/'decoder-identity.json').write_text(json.dumps({'pythonPath':str(exe),'pythonSha256':sha(exe),'helperSha256':sha(helper),'decoderVersion':'Pillow-'+PIL.__version__}),encoding='utf-8')
