# syntax=docker/dockerfile:1.7
#
# API image: Python 3.13 + uv-locked latexws-api (+ contracts) + git + TexLab. No TeX Live
# (builds run in the worker). No compiler in any stage: only prebuilt wheels are used.
#
# Build from the repository root:
#   docker build -f infra/docker/api.Dockerfile -t latexws-api .
#
# The base image is pinned by digest (multi-arch index, linux/amd64 + linux/arm64).
# Refresh with: docker buildx imagetools inspect python:3.13-slim-trixie
ARG PYTHON_IMAGE=python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.12.19@sha256:04d046b13e60d6bcec73cbc5e1cad25d680dea90c8573340950a0ac2d1aef424

FROM ${UV_IMAGE} AS uv

# ---------------------------------------------------------------------------
# TexLab release archives. BuildKit verifies each SHA-256 while downloading (ADD --checksum);
# the hashes are the ones pinned in scripts/fetch-texlab.sh. Both architectures are fetched
# (a few MB each) and the one matching the build platform is selected by `uname -m`; this
# avoids depending on the TARGETARCH build arg being populated by every builder.
# ---------------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS texlab
ADD --checksum=sha256:8697bd5e479d4584b14b7eed5c320c80ec4e1d91ebefbb6801e6bf38e9971300 \
    https://github.com/latex-lsp/texlab/releases/download/v5.26.0/texlab-x86_64-linux.tar.gz /dl/texlab-x86_64.tar.gz
ADD --checksum=sha256:a85cdfcd22454b8d8550f4b0f0620c45ab51760f302fac7a12bc18a890f70f8c \
    https://github.com/latex-lsp/texlab/releases/download/v5.26.0/texlab-aarch64-linux.tar.gz /dl/texlab-aarch64.tar.gz
RUN mkdir /out \
    && arch="$(uname -m)" \
    && case "$arch" in x86_64|aarch64) ;; *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac \
    && tar -xzf "/dl/texlab-${arch}.tar.gz" -C /out texlab \
    && test -f /out/texlab && ! test -L /out/texlab \
    && chmod 0755 /out/texlab \
    && /out/texlab --version

# ---------------------------------------------------------------------------
# Locked install of latexws-api and its dependencies into a relocatable venv.
# ---------------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS builder
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /src

# Only what the API needs; sibling workspace members (worker, cli, mcp, ...) are not copied.
COPY pyproject.toml uv.lock .python-version ./
COPY packages/contracts/pyproject.toml packages/contracts/pyproject.toml
COPY packages/contracts/src packages/contracts/src
COPY apps/api/pyproject.toml apps/api/pyproject.toml
COPY apps/api/src apps/api/src

RUN uv sync --package latexws-api --frozen --no-dev --no-editable

# ---------------------------------------------------------------------------
# Runtime image.
# ---------------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS runtime

# git: used by the API for the allowlisted Git operations (TRD section 7). No recommends,
# so no perl/ssh/gpg clients beyond what git strictly needs.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /usr/share/man /usr/share/info /usr/share/doc

COPY --from=texlab /out/texlab /usr/local/bin/texlab
COPY --from=builder /opt/venv /opt/venv

# Fixed identity so volume ownership is predictable. Directories are created here, owned by
# 10001, so that empty named volumes mounted on them inherit that ownership (Docker copies the
# image's directory metadata into a new empty volume). No login shell, no home directory.
ARG APP_UID=10001
ARG APP_GID=10001
RUN groupadd --system --gid "${APP_GID}" latexws \
    && useradd --system --uid "${APP_UID}" --gid "${APP_GID}" --no-create-home \
        --home-dir /nonexistent --shell /usr/sbin/nologin latexws \
    && install -d -o "${APP_UID}" -g "${APP_GID}" -m 0700 /state /artifacts /requests /library-files \
    && install -d -o "${APP_UID}" -g "${APP_GID}" -m 0755 /results \
    && install -d -o "${APP_UID}" -g "${APP_GID}" -m 0755 /workspace

# Fail the build if the toolchain is incomplete or a compiler slipped in.
RUN git --version \
    && texlab --version \
    && ! command -v gcc cc c++ make >/dev/null 2>&1 \
    && /opt/venv/bin/latexws-api --help >/dev/null

ENV PATH=/opt/venv/bin:/usr/local/bin:/usr/bin:/bin \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp \
    LATEXWS_HOST=0.0.0.0 \
    LATEXWS_PORT=8000 \
    LATEXWS_PROJECTS_ROOT=/workspace \
    LATEXWS_STATE_DIR=/state \
    LATEXWS_ARTIFACTS_DIR=/artifacts \
    LATEXWS_REQUESTS_DIR=/requests \
    LATEXWS_RESULTS_DIR=/results \
    LATEXWS_REFERENCE_FILES_DIR=/library-files \
    LATEXWS_TEXLAB_PATH=/usr/local/bin/texlab

# Compose mounts: WORKSPACE_DIR bind on /workspace, named volumes on /state, /artifacts,
# /requests, /library-files, /results (read-only). Run with read_only: true and tmpfs /tmp.
# 0.0.0.0 is only reachable on the internal Compose network; the port is never published.
VOLUME ["/state", "/artifacts", "/requests", "/results", "/library-files"]

USER 10001:10001
WORKDIR /state
EXPOSE 8000

# The Host header must match LATEXWS_ALLOWED_HOSTS exactly (DNS rebinding guard), so the probe
# sends the first configured allowed host.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
    CMD ["python", "-c", "import os, sys, urllib.request as u; h = os.environ.get('LATEXWS_ALLOWED_HOSTS', '127.0.0.1:8000').split(',')[0].strip(); r = u.urlopen(u.Request('http://127.0.0.1:8000/api/v1/health', headers={'Host': h}), timeout=4); sys.exit(0 if r.status == 200 else 1)"]

STOPSIGNAL SIGTERM
ENTRYPOINT ["latexws-api"]
CMD ["serve"]
