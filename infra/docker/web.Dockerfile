# syntax=docker/dockerfile:1.7
#
# Web image: Vite SPA built with pnpm (frozen lockfile), served by unprivileged nginx which also
# proxies /api/ to the API service. Listens on 8080 as UID 101, read-only rootfs compatible.
#
# Build from the repository root:
#   docker build -f infra/docker/web.Dockerfile -t latexws-web .
ARG NODE_IMAGE=node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.30-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03

# ---------------------------------------------------------------------------
# Stage 1: build the SPA.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
# Must match the "packageManager" field of the root package.json.
ARG PNPM_VERSION=12.28.0
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}" \
    && pnpm --version
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
WORKDIR /src

# Dependency layer: manifests only, so source edits do not invalidate the install.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/api-client/package.json packages/api-client/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store

COPY apps/web apps/web
COPY packages/api-client packages/api-client
RUN pnpm --filter @latexws/web build \
    # Source maps stay out of the runtime image.
    && find apps/web/dist -name '*.map' -delete

# ---------------------------------------------------------------------------
# Stage 2: runtime (nginx-unprivileged, UID/GID 101, port 8080).
# ---------------------------------------------------------------------------
FROM ${NGINX_IMAGE} AS runtime
# Public port as seen by the browser (host side of the published port). It only feeds the Host
# allowlist in the nginx template; the container always listens on 8080.
ENV WEB_PORT=8080 \
    NGINX_ENVSUBST_FILTER=^WEB_ \
    NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx/conf.d

COPY --from=build --chown=0:0 /src/apps/web/dist /usr/share/nginx/html
COPY infra/proxy/nginx.conf /etc/nginx/nginx.conf
# Rendered to /etc/nginx/conf.d/default.conf at start by the image's entrypoint (envsubst).
# Compose mounts a tmpfs on /etc/nginx/conf.d so the root filesystem can stay read-only.
COPY infra/proxy/default.conf.template /etc/nginx/templates/default.conf.template
COPY infra/proxy/security-headers.inc.template /etc/nginx/templates/security-headers.inc.template

USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD ["sh", "-c", "wget -q -O /dev/null --header \"Host: 127.0.0.1:${WEB_PORT}\" http://127.0.0.1:8080/healthz"]
STOPSIGNAL SIGQUIT
