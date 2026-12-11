# syntax=docker/dockerfile:1.7
#
# Build worker: Python 3.13 + TeX Live (Debian packages) + latexmk/biber/synctex.
# The worker has no network, no database, no credentials. It talks to the API only through the
# /requests (read-only), /results (read-write) and /jobs (scratch, read-write) volumes.
#
# Build from the repository root (the build context must contain uv.lock and the workspace):
#   docker build -f infra/docker/worker.Dockerfile -t latexws-worker .
#
# The base images are pinned by digest (multi-arch indexes, same digests as api.Dockerfile).
# Refresh with: docker buildx imagetools inspect python:3.13-slim-trixie
# Override with: --build-arg PYTHON_IMAGE=python:3.13-slim-trixie@sha256:<digest>
ARG PYTHON_IMAGE=python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.12.19@sha256:04d046b13e60d6bcec73cbc5e1cad25d680dea90c8573340950a0ac2d1aef424

FROM ${UV_IMAGE} AS uv

# ---------------------------------------------------------------------------
# Stage 1: resolve and install the worker and its locked dependencies into a venv.
# Only pure-Python / prebuilt wheels are used, so no compiler exists in any stage.
# ---------------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS builder
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /src

# Only what the worker needs; sibling workspace members (api, cli, mcp, ...) are not copied.
COPY pyproject.toml uv.lock .python-version ./
COPY packages/contracts/pyproject.toml packages/contracts/pyproject.toml
COPY packages/contracts/src packages/contracts/src
COPY apps/worker/pyproject.toml apps/worker/pyproject.toml
COPY apps/worker/src apps/worker/src

RUN uv sync --package latexws-worker --frozen --no-dev --no-editable

# ---------------------------------------------------------------------------
# Stage 2: runtime image.
# ---------------------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS runtime

# TeX Live from Debian packages, selected by the fixtures: latex base/recommended/extra,
# recommended fonts, XeTeX, LuaTeX, BibTeX extras, Biber and latexmk (SyncTeX ships with
# texlive-binaries). Installed at build time, never at runtime; no tlmgr.
# cm-super: Type 1 EC fonts for \usepackage[T1]{fontenc} (all design sizes; cm-super-minimal only
# has the 10pt ones). Without it pdfTeX generates bitmap Type 3 fonts at build time (mktexpk):
# blurry when zoomed and with unsearchable text ("ß" is extracted as "ÿ").
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        texlive-latex-base \
        texlive-latex-recommended \
        texlive-latex-extra \
        texlive-fonts-recommended \
        cm-super \
        texlive-xetex \
        texlive-luatex \
        texlive-bibtex-extra \
        biber \
        latexmk \
        fontconfig \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /usr/share/man /usr/share/info

# Fixed identity so volume and bind-mount ownership can be prepared by the host
# administrator. No login shell, no home directory.
ARG WORKER_UID=10001
ARG WORKER_GID=10001
RUN groupadd --system --gid "${WORKER_GID}" latexws \
    && useradd --system --uid "${WORKER_UID}" --gid "${WORKER_GID}" --no-create-home \
        --home-dir /nonexistent --shell /usr/sbin/nologin latexws \
    && install -d -o "${WORKER_UID}" -g "${WORKER_GID}" -m 0755 /requests /results \
    && install -d -o "${WORKER_UID}" -g "${WORKER_GID}" -m 0700 /jobs

COPY --from=builder /opt/venv /opt/venv

# Fail the build if the toolchain is incomplete or a compiler slipped in.
RUN for tool in latexmk pdflatex xelatex lualatex bibtex biber synctex; do \
        command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }; \
    done \
    && ! command -v gcc cc c++ make >/dev/null 2>&1 \
    && /opt/venv/bin/latexws-worker --version

ENV PATH=/opt/venv/bin:/usr/local/bin:/usr/bin:/bin \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp \
    LATEXWS_REQUESTS_DIR=/requests \
    LATEXWS_RESULTS_DIR=/results \
    LATEXWS_JOBS_DIR=/jobs \
    LATEXWS_TEX_BIN_DIR=/usr/bin

# Compose mounts: requests:/requests:ro, results:/results, worker_scratch:/jobs; run with
# read_only: true, tmpfs /tmp, network_mode: none, cap_drop: [ALL], no-new-privileges.
VOLUME ["/requests", "/results", "/jobs"]

USER 10001:10001
WORKDIR /jobs

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
    CMD ["latexws-worker", "health", "--max-age", "15"]

STOPSIGNAL SIGTERM
ENTRYPOINT ["latexws-worker"]
CMD ["run"]
