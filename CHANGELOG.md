# Changelog

All notable changes to LaTeX Web Workspace. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

Personal, non-commercial project. The only supported target is Chrome on macOS (arm64).

## [Unreleased]

### Added (web: problems in the editor gutter)

- **Problem icons right after the line numbers** replace the lint marker column: one icon per line
  with the most severe problem (circle-× error, triangle warning, circle-i info — shape, not only
  colour) and a tiny count when the line has several. Squiggles stay.
- **Problem card (Ficha)**: hovering an icon or a squiggle (300 ms; instant while another card is
  open) or clicking an icon shows severity, `file:line`, source (TexLab, TeX, BibTeX, Biber,
  latexmk), a plain-language reading, the tool's message, quick fixes and the collapsible log, with
  "1 de N" for lines with several problems and an *Obsoleto* badge for stale ones. Click pins it;
  Esc or a click outside closes it. Placed past the gutter, below its line or above it when the room
  below is short, never clipped; only a pointer-opened card animates.
- **Keyboard**: the gutter is one Tab stop (↑/↓ between icons, Enter opens the card and moves focus
  into it, Esc returns to the icon); **F8 / ⇧F8** go to the next / previous problem line of the file
  and open its card; **⌘.** applies the suggested fix. "Ir al siguiente problema" in the editor's
  context menu.
- **Explanations and quick fixes** from the message catalogue (`features/build/lib/explain`, now
  also covering TexLab's *Unused label/entry*, *Undefined reference*, *Duplicate label* and brace
  errors). Fixes only where deterministic: *Cargar el paquete X* (an undefined command the
  command-docs catalogue attributes to a package the root does not load; one undoable edit of the
  root buffer, never a disk write; never for biblatex) and *Escribir x_i entre $…$* (when "Missing $"
  points at a line with exactly one such token). Unknown messages show only the tool's own text.
- **Build diagnostics in the editor**: the latest build's problems now reach squiggles, icons and the
  card next to TexLab's (`tool` and `raw` carried through). They follow their text through edits
  until the next build replaces them (a TexLab update no longer puts them back on their old line)
  and read *Obsoleto* while the buffer has unsaved edits.
- TexLab's "Undefined reference" on a key inside a `\cite`-family argument reads as a missing
  citation (no `.bib`/`pliego.bib` entry or bibliography not built), not a missing `\label`; brace
  errors in a `.bib` read as a `.bib` syntax error. Build errors with no file get a thin
  banner above the editor with "Ver en Problemas". The Problems panel and status-bar counts are
  unchanged.

### Added (web: reference library UI, ADR-0007 phase 3)

- **`/library` is a real table**: key, title, authors, year, type and project count, with the
  Ledger tabs (Todas / En uso / Sin usar), accent-insensitive search (key, author, title, year,
  type, DOI), sort, paging, row selection, ••• and right-click menus. The empty state keeps its
  illustration and offers Import.
- **Import**: paste BibTeX or choose/drop a `.bib` (5 MiB checked client-side), review the preview
  (new / identical / conflict with a per-conflict Omitir/Reemplazar and "all" shortcuts; parser
  warnings listed), apply in one all-or-nothing request and see created/replaced/skipped.
  **Export** of the whole library or of the selection.
- **Inspector** for the clicked row: metadata, DOI link, projects that use it (link, stop using,
  "Usar en proyecto" toggles), BibTeX editing saved with `PUT` (⌘S; key-taken and invalid-BibTeX
  errors in Spanish) and delete with confirmation. "Usar en proyecto" for one or many references is
  a single batch request.
- **Editor reference panel with two sections**: *Proyecto* (the project's own `.bib` entries, as
  before, minus `pliego.bib`) and *Biblioteca* (the library references the project uses: cite on
  click or `\citep`/`\citet`, remove, "Añadir de la biblioteca" with search, add or add-and-cite).
  A key defined both in a project `.bib` and in `pliego.bib` is shown as a library conflict, no
  longer as a duplicate. Entries of a project `.bib` get "Añadir a la biblioteca".
- **`pliego.bib` state** in the Biblioteca section (dot on its tab when it needs attention):
  modified → "Pasar ediciones a la biblioteca" or "Restaurar" (confirmed); missing → Regenerar;
  stale → Actualizar; unavailable explained. When the root `.tex` does not load it, one click adds
  `\addbibresource{pliego.bib}` (biblatex) or the `\bibliography{…}` entry as ONE undoable edit of
  the editor buffer (never a disk write).
- **Completion**: inside `\cite{…}` (any `*cite*` command) the editor also offers library
  references the project does not know yet; picking one uses it in the project.
- `project.changed` (`change: "library"`), `.bib` and `.tex` writes refresh the panel's data.

### Added (backend: reference library, ADR-0007 phase 2)

- **Reference library API.** `GET/POST /library/references`, `GET/PUT/DELETE
  /library/references/{id}` (create and replace take one BibTeX entry; citekeys are unique
  ignoring case, 409 `REFERENCE_CITEKEY_TAKEN`), search over citekey/author/title/year/type/DOI
  with cursor paging and `projectId` filter, `POST /library/import/preview` and
  `POST /library/import` (de-duplication by citekey and normalised DOI, per-citekey
  `skip`/`replace`, all or nothing, up to 5 MiB / 5000 entries), `GET /library/export`
  (`text/x-bibtex`, sorted by citekey). Writes are human-only and audited.
- **Explicit usage.** `GET /projects/{id}/references`, `PUT/DELETE
  /projects/{id}/references/{referenceId}` and `POST /library/references/batch/usage`.
- **Generated `pliego.bib`.** Each project that uses references gets `pliego.bib` at its root,
  regenerated after every usage or reference change. Pliego never overwrites a copy changed on
  disk: `GET /projects/{id}/library-file` reports `absent|synced|modified|missing|unavailable`
  (plus `stale` and whether the root `.tex` loads it), and
  `POST …/library-file/restore|adopt-edits` resolve a modified file.
- `GET /projects/{id}/bibliography` marks entries of `pliego.bib` with `source: "library"` and
  reports keys defined both there and in a project `.bib` as `library-conflict`.
- BibTeX serializer (round-trips the tolerant parser's raw values); migration `0005_library`;
  `project.changed` events with `change: "library"`.
- MCP: read-only `search_library` tool (`usedInProject` for the bound project); Python client:
  `list_references`, `get_reference`, `export_library`, `get_library_file`.

### Changed (backend: projects and workspaces, ADR-0007)

- **A project belongs to at most one workspace.** `Project.workspaceIds` is now `workspaceId`
  (nullable); `PUT /workspaces/{id}/projects/{projectId}` moves the project; migration
  `0004_single_workspace` keeps the oldest membership of each project and adds a UNIQUE index.
- `POST /projects` accepts `workspaceId` (one unit of work); `POST /projects/batch/workspace` and
  `POST /projects/batch/lifecycle` apply a change to up to 500 projects, all or nothing;
  `GET /projects?workspace=none` lists projects without a workspace.
- `Workspace.projectCount` counts active projects only; workspace names are limited to 80
  characters in the contract too (was 200).
- **Projects root rename (breaking for API clients):** `GET /workspace/directories` is now
  `GET /projects-root/directories` (`listProjectsRootDirectories`, `ProjectsRootDirectory[List]`);
  the setting is `LATEXWS_PROJECTS_ROOT` (`LATEXWS_WORKSPACE_DIR` still works as an alias).

Redesign, phase 1 (of 3): structure and visual base.

### Added

- **Workspaces:** named groups of projects; a project can belong to several. Create them from the
  sidebar `[+]`; rename, delete (the projects stay) and add or remove projects from their table.
- **Archive and Trash:** archiving hides a project from the lists (it still opens); the trash is
  reversible, and deleting from it only unregisters the project (files stay on disk).
- **Collapsible sidebar** on every root view, with the collapse trigger hidden in the logo (⌘B);
  it lists up to N workspaces (configurable) and groups the rest under "N more" with a search.
- **Every root view is a table:** Projects, a workspace, Library (filled in phase 2), Archive,
  Trash and Settings (`/config`; `/settings` redirects), with row numbers, selection and bulk
  actions, filter, sort and a "+ New" row.
- API: `GET /projects?status=&workspace=`, `PUT /projects/{id}/archive|trash`, `/workspaces`
  CRUD and membership; migration `0003_workspaces`.

### Added (redesign phase 3: editor)

- **Top bar:** logo back to Projects, breadcrumb (Projects › project › file) and the compiler options
  in one place: Build, engine, root file, Auto and the build status; the layout menu holds the
  presets (Write, Focus, Debug, Read; ⌃1–⌃4) and one switch per pane.
- **Animated, resizable panes:** a hairline splitter that lights up on hover, shows the size while
  dragging, snaps (⅓, ½, ⅔), hides a pane when released below its minimum and resets on
  double-click; opening, closing, snapping and presets animate, the drag itself tracks the pointer.
- **Editor toolbar** only as wide as the editor (undo/redo, Insert, Cite, formatting; the rest behind
  "⋯") and an **editor context menu** (clipboard, format, insert, cite, definition, references,
  show in PDF, TODO, comment).
- **PDF pane:** thumbnails (toggle, resizable), sticky fit modes (width, full page, 1:1), ⌘/pinch
  zoom anchored at the pointer, ⌘= ⌘− ⌘0, search on demand and a context menu.
- **Citations panel:** bibliography-style entries (`[n] Authors (year). Title. Venue.`), filters
  (All, In use, Unused), "in this file" / "rest" groups and `\citep`/`\citet` on hover.
- **Word-like status bar:** words of the active file, errors/warnings (open Problems), Git, TexLab,
  position and encoding.

### Changed

- Square UI: no rounded corners anywhere (status dots stay round).
- Every section header (sidebar panels, tabs, PDF, bottom panel) is 40px with a bottom border, so
  they line up; each option has a single home (no duplicated toggles or zoom controls).
- **Ledger tables** (chosen from the round-2 prototypes): saved-view tabs with a count (All, Recent,
  No workspace), bordered search focused with ⌘K or the sidebar "Search" button, sort and refresh;
  32px rows with actions on hover; a footer with the selection count, rows per page and pagination;
  empty tables show ghost rows, an explanation and the first actions.

## [0.2.0] - 2026-12-12

First version: the MVP of [docs/PRD.md](docs/PRD.md) (FR-01 to FR-19), built from the specs in
`docs/`.

### Added

- **Projects and files (FR-01):** create from a template or register an existing folder under the
  mounted workspace; lazy file tree, tabs, save all, external-change detection; renaming with
  unsaved buffers offers "Save and rename".
- **Editor (FR-02):** CodeMirror 6 for `.tex`, `.bib` and UTF-8 text, LaTeX/BibTeX highlighting,
  search and replace; CRLF, BOM and Unicode preserved byte for byte.
- **Language server (FR-03 to FR-05, FR-10):** TexLab 5.26 supervised by the API for trusted
  projects: completion with lazily resolved details, hover, go to definition, references, outline.
- **Builds and diagnostics (FR-06, FR-09):** isolated worker with no network running `latexmk`
  (`pdflatex`, `xelatex`, `lualatex`), manual and debounced automatic builds, cancellation of the
  whole process tree, last good PDF kept on failure, LaTeX log and LSP diagnostics.
- **PDF and SyncTeX (FR-07, FR-08):** pdf.js viewer with virtualized pages, zoom and search;
  forward and inverse sync, refused when the buffer and the PDF disagree.
- **Bibliography (FR-11):** virtualized `.bib` listing and search, new entries without
  reserializing the file, `\cite` insertion.
- **Recovery (FR-12):** drafts on the server and in IndexedDB (written at least every second while
  typing), writer lease per project, session restore; a restore never overwrites silently.
- **Equation and table builders (FR-13, FR-15):** MathLive and a table grid, each inserted as one
  undoable change.
- **Local Git (FR-14):** init, status, diff, stage/unstage, commit with an explicit identity,
  history; no remotes and no destructive operations (ADR-0005).
- **API (FR-16):** versioned REST `/api/v1` with an OpenAPI contract checked in CI, WebSocket
  events with reconciliation, problem+json errors, cursor pagination.
- **CLI (FR-17):** `latexws` for instance control, projects, files, builds, PDF, diagnostics, Git,
  proposals and profiles, with `--json` and stable exit codes.
- **MCP (FR-18):** `latexws-mcp` over stdio with 14 tools behind `--allow-*` flags; agent patches
  need human approval and expire in a background sweep.
- **Docker (FR-19):** Compose stack (nginx proxy on loopback, API, worker without network) and
  `scripts/docker-smoke.sh`, an end-to-end smoke test run in CI.
- **Backup and restore:** `latexws instance backup [--include-workspace]` (online SQLite copy) and
  `latexws instance restore` (validated, keeps a pre-restore copy); upgrade and rollback steps in
  the README.
- Performance targets NFR-01 to NFR-04 measured and met ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).

### Changed

- **No authentication (ADR-0006):** access codes, tokens and sessions were removed. Safety comes
  from publishing only the web proxy on `127.0.0.1` and exact Host/Origin checks.
- PDFs are fetched by byte range: page 1 of a 20 MB PDF needs about 0.6 MB.
- End-to-end tests and CI run only on Chromium, matching the Chrome-on-macOS scope.

### Fixed

- A pending recovery draft from another editor generation is never replaced implicitly.
- File operations from a browser that does not hold the writer lease are refused.
- Worker image and CI install `cm-super`: T1 documents no longer fall back to blurry, unsearchable
  bitmap fonts.
- nginx serves `.mjs` as JavaScript, so the pdf.js worker starts in the Docker stack.

### Security

- Hardened reserved paths, request limits and the CLI install directory (the Compose file is never
  taken from the working directory); Git hooks, filters and external tools are neutralized.

[0.2.0]: https://github.com/YaelAnaya/latex-web-workspace/commits/main
