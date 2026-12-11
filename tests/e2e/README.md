# End-to-end tests (`@latexws/e2e`)

Playwright suite for the M11-01 milestone. It is the evidence for the PRD §3 acceptance criteria: each
spec file covers one area and quotes the FR it verifies.

## Run

```sh
pnpm install                                   # once, from the repo root
pnpm --filter @latexws/e2e install:browsers    # once: Chromium, Firefox, WebKit
pnpm --filter @latexws/e2e test                # all browsers
pnpm --filter @latexws/e2e test:chromium       # or test:firefox / test:webkit
pnpm --filter @latexws/e2e exec playwright test specs/05-build-pdf.spec.ts -g "cancel"
pnpm --filter @latexws/e2e report              # open the last HTML report
```

You need the same things as `scripts/dev.py`: `uv`, `pnpm`, `git`, a TeX Live with `latexmk` on `PATH` or in
`/Library/TeX/texbin`, and TexLab at `.data/bin/texlab` (`scripts/fetch-texlab.sh`). Without TexLab the LSP specs fail.

## What the harness does

`support/global-setup.ts` starts an **isolated stack** once per run and stops it at the end. It never touches
`.data` or your dev servers:

1. Creates a temp dir under the system temp folder, so it is outside any Git repository. The dir holds its own
   `workspace/`, `state/`, `artifacts/`, `requests/`, `results/`, `jobs/` and `logs/`. There is no secret: the product
   has no authentication.
2. Builds the SPA (`vite build` into the temp dir), then serves it with `vite preview` on **5183**. The preview
   server proxies `/api` to the API through `LATEXWS_API_URL`. A production build avoids Vite dev's dependency
   re-optimisation, which reloads pages mid-test. To use the dev server instead, set `E2E_WEB_MODE=dev`.
3. Starts the API (`latexws-api serve`, `LATEXWS_DEV_MODE=true`, real TexLab) on **8011**. It also starts the
   build worker (`latexws-worker run`, real TeX Live). Both share the temp spool.
4. Waits for the SPA and the proxied API. Tests create, trust and inspect projects through the REST API with plain
   requests (no `Origin`, `Content-Type: application/json` on mutations), the way the CLI does on the same machine.
   To act as the MCP agent (`10-proposals`) they send `X-Latexws-Client: mcp` plus a fixed `X-Latexws-Client-Id`
   (`MCP_HEADERS` in `support/api.ts`); approval is always done in the web UI.

Each test copies a fixture from `tests/fixtures/projects/` into the temp workspace under a unique name. The suite
runs serially (`workers: 1`) because the worker has a single global build slot.

Helpers:

- `support/api.ts`: REST client, fixture projects, builds.
- `support/fixtures.ts`: `test` with an English UI, plus explorer and editor helpers. The
  editor helpers read the CodeMirror state directly.
- `specs/01-access.spec.ts` serves a hostile page on a second loopback port and checks that cross-origin requests
  (no-cors `text/plain`, CORS JSON, auto-submitted forms, multipart upload) neither change server state nor can be read.
- `support/<area>.ts`: helpers for a single area.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `E2E_API_PORT` / `E2E_WEB_PORT` | `8011` / `5183` | Ports of the isolated stack (run several suites side by side) |
| `E2E_WEB_MODE` | `preview` | `dev` serves the SPA with the Vite dev server |
| `E2E_KEEP_TMP` | unset | Keep the temp dir (process logs in `<tmp>/logs/`) |
| `E2E_OUTPUT_DIR` / `E2E_REPORT_DIR` | `test-results` / `playwright-report` | Artifact folders |

Failures keep a trace, a screenshot and an aria snapshot (`error-context.md`) in `test-results/`. Browser console
errors are attached to each failed test.
