from pathlib import Path
import hashlib,json
root=Path('/app')
exe=Path('/opt/nana-decoder/bin/python')
helper=root/'src/media/crop_private_upload_face.py'
model=root/'src/media/face_detection_yunet_2023mar.onnx'
if not exe.is_file()or exe.is_symlink()or not helper.is_file()or helper.is_symlink()or not model.is_file()or model.is_symlink():raise SystemExit('FACE_CROP_IMAGE_BUILD_REFUSED')
import cv2,numpy
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
(root/'face-crop-identity.json').write_text(json.dumps({
 'pythonPath':str(exe),
 'pythonSha256':sha(exe),
 'helperSha256':sha(helper),
 'modelSha256':sha(model),
 'method':'yunet_head_rect_v1',
 'opencvVersion':getattr(cv2,'__version__','unknown'),
 'numpyVersion':getattr(numpy,'__version__','unknown'),
}),encoding='utf-8')