# syntax=docker/dockerfile:1
#
# Paperloom with every converter included: LibreOffice (Office files), Ghostscript
# (a last resort of Repair PDF), Chromium (HTML to PDF) and English OCR data.
#
#   docker build -t paperloom .
#   docker run -p 3000:3000 -v paperloom-data:/data -e APP_SECRET=... -e APP_URL=https://pdf.example.com paperloom
#
# Values that are compiled into the pages are build arguments, for example:
#   docker build --build-arg NEXT_PUBLIC_APP_NAME="Acme PDF" --build-arg FILE_RETENTION_MINUTES=60 -t paperloom .

FROM node:22-trixie-slim AS base
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        python3 python3-venv \
        libreoffice-writer libreoffice-calc libreoffice-impress \
        ghostscript chromium tesseract-ocr-eng \
        fonts-liberation2 fonts-dejavu-core fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
        ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---------------------------------------------------------------------------
FROM base AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential python3-dev \
    && rm -rf /var/lib/apt/lists/*

# Dependencies first, so that they are cached while the source changes.
# .npmrc switches install scripts off: no package needs one (see the file for the reason).
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY engine/requirements.txt engine/requirements.txt
RUN python3 -m venv engine/.venv \
    && engine/.venv/bin/pip install --no-cache-dir -r engine/requirements.txt

COPY . .
ARG NEXT_PUBLIC_APP_NAME=Paperloom
ARG NEXT_PUBLIC_OPERATOR_NAME=
ARG NEXT_PUBLIC_CONTACT_EMAIL=
ARG FILE_RETENTION_MINUTES=120
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---------------------------------------------------------------------------
FROM base AS runtime
# Chromium's own sandbox needs privileges a container does not grant by default,
# so it is switched off here: the container is the isolation boundary.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data \
    CHROME_PATH=/usr/bin/chromium \
    CHROME_NO_SANDBOX=true
COPY --from=build /app /app
RUN useradd --system --create-home --uid 10001 paperloom \
    && mkdir -p /data \
    && chown -R paperloom:paperloom /data
USER paperloom
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["tini", "--"]
CMD ["node", "server.mjs"]
