# ALY-14 upload auto-crop (keep original + face crop reference). Docker context = repository root.
FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=10000
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*
COPY requirements-decoder.txt ./requirements-decoder.txt
RUN python3 -m venv --copies /opt/nana-decoder && /opt/nana-decoder/bin/pip install --no-cache-dir --require-hashes --only-binary=:all: -r requirements-decoder.txt
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY api/src ./src
COPY api/vendor ./vendor
COPY api/database/EXPECTED-SCHEMA.json ./database/EXPECTED-SCHEMA.json
COPY source/cloudPixelDecoder.cjs source/privateImageApi.cjs source/decode-private-upload.py source/faceCropper.cjs source/crop_private_upload_face.py source/face_detection_yunet_2023mar.onnx ./src/media/
COPY build-decoder-identity.py build-face-crop-identity.py ./
RUN /opt/nana-decoder/bin/python -I -B /app/build-decoder-identity.py && /opt/nana-decoder/bin/python -I -B /app/build-face-crop-identity.py && chmod -R a-w /app /opt/nana-decoder
USER node
EXPOSE 10000
STOPSIGNAL SIGTERM
CMD ["node", "src/server.cjs"]