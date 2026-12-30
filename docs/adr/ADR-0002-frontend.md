# ADR-0002 · Web frontend foundation (apps/web, packages/api-client)

**Status:** accepted · **Date:** 2026-12-10 · **Scope:** `apps/web` (`@latexws/web`), `packages/api-client` (`@latexws/api-client`)

> **Superseded in part by [ADR-0006](ADR-0006-local-no-auth.md) (2026-12-11):** no `/login` route, auth guard, session cookie, CSRF header or token UI; the app boots straight into `/projects`, and Settings > Integrations is now "Agents (MCP)" (generated `latexws-mcp --project <name> [--allow-propose ...]` config, no tokens). Superseded items are marked inline.

The README, TRD §2/§4/§6 and the UX brief fix the stack. This ADR records the choices they leave
open, the LaTeX grammar evaluation that TRD §4 asks for, and the parts that are still stubs.

## 1. Versions

Every version is pinned exactly (`pnpm add -E`). We chose the newest release of a major line we
know well over a brand-new major. pnpm's `minimumReleaseAge` policy also applies: we pinned
`@codemirror/view` 6.44.2 and `@testing-library/user-event` 14.6.13 instead of releases that were
only a few days old.

| Area | Package | Version | Note |
|---|---|---|---|
| Build | vite / @vitejs/plugin-react | 7.3.8 / 5.2.0 | Vite 8 is too new to adopt yet |
| Language | typescript | 5.9.3 | typescript-eslint 8.75 supports `<6.1`, which rules out TS 7 (native) |
| UI | react / react-dom | 19.2.9 | `useEffectEvent`, ref-as-prop, `<Context value>` |
| Routing | @tanstack/react-router | 1.171.0 | code-based routes (§2) |
| Data | @tanstack/react-query | 5.108.7 | |
| State | zustand | 5.0.16 | layout, selection and connection only |
| Styling | tailwindcss / @tailwindcss/vite | 4.1.18 | shadcn/ui (radix base, `radix-nova`) with radix-ui 1.8.4 |
| Editor | @codemirror/* | state 6.7.6, view 6.44.2, language 6.13.1, commands 6.11.2, search 6.7.3, autocomplete 6.20.4, lint 6.9.8, legacy-modes 6.5.5 | single `@codemirror/view` in the tree (checked with `pnpm why`) |
| PDF | pdfjs-dist | 5.4.624 | worker bundled from node_modules |
| i18n | i18next / react-i18next | 25.10.10 / 15.7.4 | |
| Icons | lucide-react | 0.577.0 | |
| API | openapi-fetch / openapi-typescript | 0.17.0 / 7.13.0 | |
| Tests | vitest / jsdom / @testing-library/react | 4.1.12 / 27.4.0 / 16.3.3 | jest-dom 6.9.1, because 6.10.0 is deprecated upstream |
| Lint | eslint / typescript-eslint / react-hooks | 10.16.0 / 8.75.0 / 7.1.1 | ESLint 9 is out of support. react-hooks 7 includes the React Compiler rules (`refs`, `set-state-in-effect`, …) |

We removed some dependencies that `shadcn init` added. The `cn` package went back to
`clsx` + `tailwind-merge`. `@fontsource-variable/geist` is gone because the brief asks for the
system UI font. The `shadcn` runtime dependency is gone too: its 100 lines of CSS variants are
vendored in `src/styles/shadcn-base.css`.

## 2. Structure and state ownership

```
apps/web/src/
  app/         router (code-based route tree + context), query client, auth-guard test (removed by ADR-0006)
  routes/      page components: login (removed by ADR-0006), projects, workspace, settings, project-settings, root/errors
  features/    projects editor build viewer outline bibliography git integrations recovery workspace
  components/  ui/ (shadcn, generated) and app/ (IconButton, Splitter, QueryState, PageHeader)
  lib/         api client singleton, DTO types, auth, i18n, query keys, stubs, storage, utils
  stores/      zustand: layout (persisted), selection, connection, preferences
```

- **Code-based TanStack Router** rather than the file-based plugin. With the plugin,
  `routeTree.gen.ts` would have to exist before `tsc` runs. The pinned `@tanstack/router-cli`
  (1.168.x) also lags the plugin's generator (1.169.x). A hand-written tree is short (7 routes),
  fully typed through `Register`, and tests can inject a memory history and a fake API client
  through the router context. The heavy routes (`workspace`, `settings`, `project-settings`) use
  `lazyRouteComponent`, so CodeMirror (≈400 kB) and pdf.js (≈400 kB) never load on `/login` or
  `/projects`.
- **Auth guard (superseded by ADR-0006: removed; the app boots into `/projects`, there is no `/login`, no `checkAuth` and no `onUnauthorized` hook).** A pathless `authenticated` layout route calls `checkAuth` in `beforeLoad`, using
  `GET /api/v1/auth/session` through Query. A 401 or 403 redirects to `/login?redirect=…`, and
  `safeRedirect` rejects `//host`, `/\host`, external URLs and loops. Other errors (503, network)
  reach the route error boundary, so the API being down never sends the user to the login screen.
  In `main.tsx`, a global `onUnauthorized` hook sends any later 401 to `/login`. That path never
  touches editor buffers.
- **Text ownership.** CodeMirror `EditorState` is the only copy of buffer text. `EditorSession`
  (`features/editor/lib/editor-session.ts`) keeps one `EditorState` per tab, with doc, selection
  and undo history, plus a scroll snapshot. One `EditorView` swaps states when the tab changes.
  React reads only tab metadata (name, dirty, EOL/BOM), through `useSyncExternalStore`. Query
  never caches documents: the stub opens them with `gcTime: 0`. Zustand holds only layout,
  selection (active path, cursor) and connection state. UI preferences (theme, language, font
  size) are a separate persisted store until the settings API exists.
- **Dirty tracking** compares against the base document, using `Text.eq`, which costs O(n) only
  when the lengths are equal. Each tab also keeps the server `diskHash` as its base hash, for
  `If-Match`. `markSaved(path, newHash, docThatWasSent)` keeps a tab dirty when the user typed
  while a save was in flight. `diskHashOf()` recomputes SHA-256 over the exact bytes that would be
  written, for reconciliation after a reconnect.
- **EOL/BOM.** `decodeText` strips the BOM, normalises CRLF/CR to LF for CodeMirror and records
  `{eol, bom, saveEol}`. `serializeText` re-applies them on save. `MIXED` files cannot round-trip
  through an LF buffer, so saving one requires confirmation (TRD §3). The save then unifies to the
  dominant EOL. Invalid UTF-8 throws: `TextDecoder` runs with `fatal: true`, so bytes are never
  silently replaced.
- **Late-bound commands.** Editor states and their keymaps (Mod-S, Mod-Enter…) are created once
  per tab, but the handlers are React callbacks. `CommandRegistry` is a stable object whose
  handlers are swapped from a layout effect. This avoids reading refs during render, which the
  React Compiler lint rule forbids.

## 3. LaTeX/BibTeX grammar (TRD §4 evaluation)

| Criterion | `codemirror-lang-latex` 0.6.2 (npm) | `stex` from `@codemirror/legacy-modes` 6.5.5 |
|---|---|---|
| Licence | **AGPL-3.0-or-later** | MIT |
| Maintenance | 0.x, one maintainer, first release 2026-04 | maintained with CodeMirror itself |
| Parser | Lezer LR (incremental tree, folding, structure) | CM5-style stream tokenizer, no tree |
| Peer deps | 11, including `@lezer/generator` (a build-time tool) | none beyond `@codemirror/language` |
| Comments, escapes (`\%`), groups, inline math | yes | yes |
| Display-math environments, verbatim | yes | **no**, fixed by our wrapper (below) |
| BibTeX | no | no |

**Decision: `stex` plus a thin wrapper.** The licence decides it. AGPL-3.0 would apply its
network-use terms to the whole SPA and its distribution, which is unacceptable for a
dependency that only provides highlighting. The other factors (a 0.x release, one maintainer, an
unusual peer set) point the same way. The gaps found in `stex` are handled in
`features/editor/lib/latex-language.ts`:

- Verbatim-like environments (`verbatim`, `Verbatim`, `lstlisting`, `minted`, `comment`,
  `alltt`) are opaque: the content is a single `string` token up to the matching `\end{…}`.
- Display-math environments (`equation`, `align`, `alignat`, `gather`, `multline`, `flalign`,
  `displaymath`, `math`, `eqnarray`, including starred forms) are tokenised with `stexMath`.
- Citation keys (`\cite`, `\parencite`, `\textcite`, `\autocite`, …) get their own `citation`
  token, which the brief's `citation` colour needs. The optional `[…]` argument is skipped.
- `stex`'s `copyState` copies its command stack shallowly, so states share mutable objects.
  The wrapper deep-copies them, which keeps incremental re-tokenisation consistent.

BibTeX has no mode in legacy-modes. `bibtex-language.ts` is a small stream tokenizer for entry
types, keys, fields, braced and quoted values (nested, multi-line), numbers, `#`
concatenation, and text outside entries, which it treats as comments. Both tokenizers are
covered by `languages.test.ts`.

**Limits and revisit conditions.** A stream tokenizer produces no syntax tree, so there is no
structural folding and no tree-based outline. The outline (FR-10) is a table of contents built
by a small local parser (`features/outline/lib/document-toc.ts`, on top of `document-structure.ts`):
headings numbered like LaTeX, plus figures/tables by caption. TexLab's document symbols were the
first source, but they list macro definitions, list items and equations as entries; the local
parser follows unsaved edits and works without TexLab and in untrusted projects (scope: one
document, headings on one line). User-defined verbatim environments and `\verb|…|` are not handled yet. We will
revisit if a permissively licensed Lezer LaTeX grammar matures, or if a fixture shows
highlighting that is wrong in a way that matters.

## 4. LSP seam (FR-03/04/05/09)

`lsp-adapter.ts` defines a transport-agnostic `LspAdapter` with `complete`, `hover`,
`definition` and `references`, all in 0-based UTF-16 positions with document `(generation,
version)`. It also provides CodeMirror bindings:

- a completion source that drops responses for stale versions;
- a hover tooltip rendered with `textContent` only, so no active HTML;
- F12 / Shift+F12;
- `diagnosticsTransaction()` for pushed LSP and build diagnostics via `@codemirror/lint`. These
  are shown by underline style and gutter icon, not colour alone.

`positions.ts` converts between CodeMirror offsets and `{line, character}`. It clamps per the
LSP spec and never splits a surrogate pair. It also handles raw CRLF/CR text and code-point
columns. The adapter is backed by the `/lsp` WebSocket (`lsp-client.ts`); `nullLspAdapter`
is a no-op that never invents results (used in tests).

## 5. Layout, design and accessibility

- We use our own accessible `Splitter` (WAI-ARIA separator: arrows, PageUp/PageDown, Home/End,
  Enter to reset, pointer drag) instead of `react-resizable-panels`. The brief specifies pixel
  constraints: sidebar 180–420 px, panel 96–420 px, and editor/PDF at least 320 px each. Those
  map directly to pixel state, and percentage-based panels would need conversion logic.
  Sizes persist in `localStorage` through a never-throwing wrapper (`lib/storage.ts`).
  TODO(session-api): `PUT P/session`.
- In compact mode (narrow window, down to 900×600) the sidebar becomes an overlay and an
  Editor/PDF toggle replaces the split. Both panes stay mounted, so no state is lost.
- Tokens are the brief's palette as CSS variables in `index.css`, light by default with `.dark`,
  plus code tokens (`command`, `comment`, `math`, `string`, `delimiter`, `citation`). PDF pages
  stay white in dark mode. Shadows appear only on overlays. Focus rings are 2 px. Icon-only
  buttons have aria-labels and text tooltips. Status is shown with icon and text, never colour
  alone. The contrast ratios noted in `index.css` are computed estimates, not an audit.
- i18n: Spanish is the default catalog (`lib/i18n/es.ts`). The English catalog is typed against
  it, so a missing key fails `tsc`.

## 6. PDF viewer (FR-07/08)

- pdf.js is loaded lazily. The worker comes from `pdfjs-dist/build/pdf.worker.min.mjs?url`,
  bundled by Vite with no CDN. Documents open with `isEvalSupported: false` and
  `enableXfa: false`, same-origin (`withCredentials: false`; no cookie is involved after ADR-0006) and with range support.
- **Candidate swap.** A new artifact is loaded and validated (page 1 fetched) before it replaces
  the visible document. If loading fails, the previous PDF stays and an alert is shown. The
  scroll anchor (page plus fraction) is captured before the swap and restored with the page
  index clamped. The same mechanism keeps the reading position when zooming.
- **Virtualisation.** Only visible pages ±1 are rendered. Each has a DPR-aware canvas, a text
  layer (for selection and search highlighting) and a SyncTeX box overlay. Page sizes are
  estimated from page 1 and refined as pages render.
- Zoom runs from 50 to 400 %, with fit width and fit page. Search is basic: it finds pages and
  highlights matching text runs.
- **Coordinates.** `coordinates.ts` converts between client points and PDF user space (1-based
  page, bottom-left origin) through `viewport.convertToPdfPoint` /
  `convertToViewportPoint`, relative to the CSS bounding rect, not DPR. `createViewport()`
  copies the pdf.js `PageViewport` maths so tests can cover scale, rotation 0/90/180/270,
  crop-box offsets and `userUnit` without pdf.js. Production code passes the real viewport.
- **Inverse sync** is Alt+click, as the brief specifies (`isInverseSyncClick` in
  `viewer/lib/sync.ts`; Cmd/Ctrl+click and Shift+Alt+click keep their usual meaning), plus a
  toolbar button that acts on the centre of the visible page as the keyboard alternative.
  Forward sync is Ctrl/Cmd+Shift+Enter (editor keymap and workspace shortcut) plus a PDF
  toolbar button; boxes are highlighted and fade out (no animation with reduced motion).
- **Revision guard.** Forward sync is refused for a dirty buffer. An inverse-sync location is
  revealed only when the target buffer is clean and its base hash equals the location's
  `diskHash` (open tab: `getBaseHash`; otherwise `GET P/files/manifest`). Otherwise the PDF pane
  shows «The location corresponds to another revision of the file.» with *Save and build*.
- **pdf.js runtime data** (`cmaps`, `standard_fonts`, `wasm`, `iccs`) is served from our origin
  under `/pdfjs/*` by the `latexws:pdfjs-assets` Vite plugin (dev middleware, emitted on build)
  and passed as `cMapUrl` / `standardFontDataUrl` / `wasmUrl` / `iccUrl`.

## 7. API client

`createApiClient()` wraps `openapi-fetch`:

- requests use `credentials: 'same-origin'` (no cookie is involved any more);
- *(Superseded by ADR-0006)* every non-GET/HEAD/OPTIONS request carried `X-CSRF-Token`. There is no CSRF token now.
  Instead every mutation sends `Content-Type: application/json` (even without a body) and the
  client may send `X-Latexws-Client: web` and a label; the browser adds `Origin` itself;
- every non-2xx response throws a typed `ApiError {code,status,detail,requestId,retryable}`
  parsed from RFC 9457 problem details. The parser tolerates non-JSON bodies and takes the
  request ID from the `X-Request-Id` header when the body has none;
- network failures become a retryable `NETWORK_ERROR`.

Query retries only errors marked `retryable`, and mutations are never retried. The real
`openapi.json` from apps/api has replaced the placeholder, and every route the web uses is typed
from it. `lib/api-contract.ts` only adds domain constants (engines, statuses, ...) next to
aliases of the generated schemas.

## 8. Wired vs stubbed

**Status (2026-12-10, integration pass): everything is wired; nothing is stubbed.** The table
below was originally "wired / stubbed"; it now lists the real calls each feature makes (checked by
grepping `apps/web/src` for `api.typed.*` calls and for `TODO`/`stub`/`NOT_IMPLEMENTED` markers:
none remain). The `lib/stub.ts` helpers (`stubQueryOptions`, `NOT_IMPLEMENTED_CLIENT`) and the
hand-written `ASSUMED` DTOs (`Page<T>`) were deleted because no feature used them any more.

| Area | Real endpoints |
|---|---|
| Health | `GET /health` (the former `/auth/session` calls are superseded by ADR-0006) |
| Projects | `GET/POST /projects` (cursor pagination followed to the end), `GET /projects/{id}`, `GET /workspace/directories`, `PATCH .../settings`, `PUT .../trust` (project settings page, root-file menu, build dialogs) |
| Files and documents | `GET/DELETE .../files`, `GET .../files/manifest`, `POST .../files/rename`, `GET/PUT .../document`, `GET .../assets` |
| Recovery | `GET/PUT/DELETE .../drafts`, `GET/POST/PUT/DELETE .../lease`, `GET/PUT .../session` (open tabs and viewer state per project) |
| Builds, PDF, sync | `GET/POST .../builds`, `.../builds/{id}/cancel`, `.../builds/{id}/logs`, `.../artifacts/latest`, `.../artifacts/{id}/pdf`, `POST .../artifacts/{id}/sync`, `GET .../diagnostics` |
| Bibliography | `GET .../bibliography` |
| Git | `GET .../git/{status,diff,log}`, `POST .../git/{init,stage,unstage,commit}`, `GET/PUT /git/identity` |
| Agents | `GET .../proposals`, `GET .../proposals/{id}`, `POST .../proposals/{id}/{approve,reject}`, `GET .../activity` (Settings > Agents (MCP) generates a `latexws-mcp` config and calls no token endpoint; `/tokens` is superseded by ADR-0006) |
| Realtime | project events WebSocket (`features/workspace/lib/events.ts`, drives the connection indicator and query invalidation) and the LSP WebSocket (`features/editor/lib/lsp-client.ts`) |

Two stores remain per-browser by design, not as stubs: `layout-store` (pane sizes and visibility)
and `preferences-store` (theme, language, editor font size) persist to `localStorage`; the API
has no per-user preferences endpoint. Per-project tabs and viewer state go through the server
session above.

## 9. Follow-ups

Done since the first version of this ADR: the integration milestone (all stubs replaced), the
IndexedDB draft fallback and editor lease, location history, the Equation and Table builders, the
Git panel, the Explorer keyboard model and the project settings form. Playwright E2E lives in
`tests/e2e` (see its README).

Still open:

- A VoiceOver/NVDA pass with measured contrast (NFR-07); `@axe-core/playwright` checks run in the
  E2E suite but are not a substitute.
- The equation builder (MathLive) has only unit-level coverage in jsdom: its custom element,
  virtual keyboard and IME behavior need a manual check in each browser (Chromium, Firefox,
  WebKit).
- Superseded: the backend now offers `resolve` (see BACKEND_SCHEMA section 4), so completion
  documentation can load lazily; the frontend adapter adopts it separately.
