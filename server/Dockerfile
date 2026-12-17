# syntax=docker/dockerfile:1.7
# =============================================================================
# Application 3 — citizen-petition-ai — BACKEND (Express + SQLite + Tesseract)
#
# BUILD FROM THE REPOSITORY ROOT. This is an npm workspace monorepo with a
# single root package-lock.json; `npm ci` is only satisfiable at the root with
# all three package.json files present.
#
#     docker build -f server/Dockerfile -t citizen-petition-ai-api .
#
# THE /app/server/dist LAYOUT IS LOAD-BEARING.
# Every runtime path is resolved from the compiled file's own location via
# import.meta.url, so the server/ nesting must be preserved exactly:
#
#   /app/eng.traineddata             <- ocr.ts   LANG_PATH = dist/core/../../..
#   /app/tam.traineddata                         (also tesseract.js cachePath)
#   /app/osd.traineddata
#   /app/server/package.json         <- supplies "type":"module" to dist/*.js
#   /app/server/dist/core/ocr.js
#   /app/server/dist/db/schema.sql   <- db.ts    '../db/schema.sql'
#   /app/server/dist/db/knowledge-schema.sql
#   /app/server/data/                <- db.ts    DATA_DIR = dist/core/../../data
#   /app/server/data/uploads/        <- citizenPetitions.ts UPLOAD_DIR
#
# Flattening dist to /app/dist breaks LANG_PATH — it would resolve to "/".
#
# PYTHON IN THE RUNTIME IS FOR PyMuPDF, AND FOR NOTHING ELSE.
#
# PyMuPDF IS installed, pinned, by the `pymupdf` stage below. It is not a
# nicety: pdf.js cannot draw every embedded font. A real petition embeds a
# subset of NirmalaUI with no ToUnicode table; pdf.js renders every glyph as a
# tofu box and OCR reads ZERO characters from a page that is perfectly legible
# in a browser. That file's text layer is wrong in the same way, so rendering
# with MuPDF and running OCR over the image is the only route that recovers the
# document as written. See the header of server/src/core/mupdf.ts.
#
# PaddleOCR and PaddlePaddle remain deliberately EXCLUDED. paddlepaddle alone
# adds 2-3 GB and this host is shared with Applications 1 and 2; PyMuPDF adds
# roughly 75 MB. paddle.ts probes `import paddleocr`, not merely the presence
# of an interpreter, so with Python installed and paddleocr absent it still
# reports unavailable and GET /ocr-engines reads exactly as before. Tesseract
# WASM continues to do the OCR itself.
# =============================================================================

ARG NODE_IMAGE=node:22-bookworm-slim


# ---------------------------------------------------------------------------
# base — shared runtime libraries for the two native modules
#
#   canvas@3        cairo / pango / jpeg / gif / rsvg   (PDF rasterisation)
#   better-sqlite3  no shared libs beyond libc
#
# Fonts are here because node-canvas draws PDF pages whose fonts are not always
# embedded; without them a Tamil page rasterises to blanks before OCR sees it.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base

RUN apt-get update && apt-get install -y --no-install-recommends \
        libcairo2 \
        libpango-1.0-0 \
        libpangocairo-1.0-0 \
        libjpeg62-turbo \
        libgif7 \
        librsvg2-2 \
        libpixman-1-0 \
        libfreetype6 \
        libfontconfig1 \
        fonts-liberation \
        fonts-noto-core \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app


# ---------------------------------------------------------------------------
# builder — full (dev + prod) install, then compile TypeScript
#
# NODE_ENV is deliberately NOT set to production here: that would make npm skip
# devDependencies, and typescript/@types live there.
# ---------------------------------------------------------------------------
FROM base AS builder

# node-gyp's toolchain, used only if a prebuilt binary is unavailable for this
# platform. `python3` here is node-gyp's build-time requirement — it is NOT
# PaddleOCR. The runtime stage has its own, separate Python, installed for
# PyMuPDF only; nothing from this stage's toolchain reaches it.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        pkg-config \
        python3 \
        libcairo2-dev \
        libpango1.0-dev \
        libjpeg-dev \
        libgif-dev \
        librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*

# Workspace manifests + the single root lockfile, copied before the sources so
# the install layer survives a source-only change.
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

# Scoped to the server workspace: the API image has no use for vite or react.
# Falls back to a full `npm ci` if workspace scoping is unavailable.
RUN npm ci --workspace=server --include-workspace-root \
    || npm ci

COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src

# tsc -p server/tsconfig.json  ->  /app/server/dist
RUN npm run build --workspace=server

# tsc emits .js only. These two .sql files are read at runtime by db.ts and
# seed-tn.ts from dist/db/, so they must be placed there by hand — without
# them initSchema() throws on the first line of the boot sequence.
RUN cp server/src/db/schema.sql server/src/db/knowledge-schema.sql server/dist/db/

# Fail the build now, not at container start, if either file is missing.
RUN test -f server/dist/index.js \
    && test -f server/dist/db/seed-tn.js \
    && test -f server/dist/db/schema.sql \
    && test -f server/dist/db/knowledge-schema.sql


# ---------------------------------------------------------------------------
# prod-deps — production-only dependency tree
#
# Kept separate from `builder` so the runtime image never inherits typescript,
# tsx, @types/* or the compiler's intermediate state.
# ---------------------------------------------------------------------------
FROM base AS prod-deps

RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        pkg-config \
        python3 \
        libcairo2-dev \
        libpango1.0-dev \
        libjpeg-dev \
        libgif-dev \
        librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

RUN (npm ci --omit=dev --workspace=server --include-workspace-root \
     || npm ci --omit=dev) \
    && npm cache clean --force


# ---------------------------------------------------------------------------
# pymupdf — the MuPDF renderer, built here so pip never reaches the runtime
#
# `--target` produces a self-contained package directory rather than a system
# or virtual environment, so the runtime stage copies exactly the library and
# nothing else: no pip, no setuptools, no wheel, no build metadata.
#
# The version is PINNED. mupdf.ts pipes a rendered page straight into OCR, so
# a renderer change alters glyph rasterisation and therefore recognition
# accuracy. That is a deliberate upgrade, never an implicit one.
#
# pymupdf ships a manylinux_2_28 cp310-abi3 wheel that declares no
# dependencies: MuPDF is statically linked inside it. bookworm provides glibc
# 2.36 and CPython 3.11, so it needs no extra apt packages at all.
# --break-system-packages is required because bookworm's pip enforces PEP 668;
# it is harmless here because --target writes to its own directory and never
# touches the system site-packages.
# ---------------------------------------------------------------------------
FROM base AS pymupdf

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 \
        python3-pip \
    && rm -rf /var/lib/apt/lists/*

RUN pip3 install --no-cache-dir --break-system-packages \
        --target=/pymupdf \
        pymupdf==1.27.2


# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM base AS runtime

# NODE_ENV=production is load-bearing, not cosmetic. auth.ts throws at startup
# when it is set and JWT_SECRET is absent, so a missing secret fails fast
# instead of silently signing tokens with the insecure development default.
# It also enables HSTS and the Secure flag on the session cookie.
ENV NODE_ENV=production \
    PORT=4000 \
    OCR_LANGS=tam+eng \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PYTHONPATH=/opt/pymupdf \
    PYTHONDONTWRITEBYTECODE=1

# --- MuPDF PDF renderer ---------------------------------------------------
# THE SYMLINK IS LOAD-BEARING. mupdf.ts spawns `python`, not `python3`, in
# both isMuPdfAvailable() and renderPdfWithMuPdf(). Debian's python3 package
# ships pdb3, pydoc3 and pygettext3 and NO unversioned /usr/bin/python —
# only python-is-python3 provides that. Without this link the spawn fails
# ENOENT, isMuPdfAvailable() resolves false, and the renderer falls back to
# pdf.js exactly as if Python had never been installed — which is the very
# failure this stage exists to remove, and it leaves no trace in any log.
#
# python3 only, no python3-pip: pip stays in the `pymupdf` stage.
RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/python3 /usr/local/bin/python

# The library and nothing else. PYTHONPATH above puts it on the import path.
# It stays root-owned and read-only to the `node` user, which is what we want;
# PYTHONDONTWRITEBYTECODE stops every spawn retrying a .pyc write into a
# directory it cannot write to.
COPY --from=pymupdf /pymupdf /opt/pymupdf

# Fail the BUILD, not the first petition upload.
#
# Every failure mode here is silent at runtime: a missing interpreter, a
# missing symlink, a wheel built for the wrong libc, a PYTHONPATH that does not
# resolve — all end the same way, with isMuPdfAvailable() returning false and
# the image quietly serving the pdf.js behaviour it was built to replace. This
# line is the only thing that turns any of them into a red build.
RUN python -c "import fitz; print('PyMuPDF', fitz.__doc__)"

# --- Tesseract language models -------------------------------------------
# These belong at the application root: ocr.ts resolves LANG_PATH three levels
# up from server/dist/core. They are also tesseract.js's cachePath, which is
# why /app itself must be writable by the runtime user (see the chown below).
COPY eng.traineddata tam.traineddata osd.traineddata /app/

# --- dependencies ---------------------------------------------------------
COPY --from=prod-deps /app/node_modules ./node_modules

# --- manifests ------------------------------------------------------------
# server/package.json is REQUIRED, not decorative: Node walks up from
# server/dist/index.js to find the nearest package.json, and its
# "type": "module" is what makes the emitted ESM load at all.
COPY package.json ./package.json
COPY server/package.json ./server/package.json

# --- compiled application (dist layout preserved verbatim) ----------------
COPY --from=builder /app/server/dist ./server/dist

# --- writable paths -------------------------------------------------------
# /app            non-recursive: tesseract.js writes its cache here.
#                 node_modules and the .traineddata files stay root-owned and
#                 read-only, which is what we want.
# /app/server/data recursive: SQLite (WAL needs to create -wal and -shm
#                 siblings) and the upload directory. Creating it here with
#                 node ownership also means a named volume mounted over it
#                 inherits that ownership instead of coming up root-owned.
RUN mkdir -p /app/server/data/uploads \
    && chown node:node /app \
    && chown -R node:node /app/server/data

USER node

EXPOSE 4000

# A real HTTP check, not a process check. index.ts retries EADDRINUSE five
# times and then gives up while leaving the process alive, and its
# uncaughtException handler swallows crashes — so a liveness-only check would
# report green on a container that is listening on nothing.
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Run exactly one replica. The rate limiter, the SSE subscriber set, the job
# runner and the login lockout are all in-process, and SQLite in WAL mode takes
# a single writer — a second replica breaks real-time delivery and risks the
# database file.
#
# First boot must also seed, or GRIEVANCE_OFFICER is created with no
# permissions and every route answers 403. The compiled seed runs without tsx:
#     docker compose -p citizen-petition-ai exec api node server/dist/db/seed-tn.js
CMD ["node", "server/dist/index.js"]
