# App Flow · v0.2.0

## 1. Navigation map (SPA)

| Route | Screen | Entry/exit |
|---|---|---|
| `/projects` | Active projects (tabs: All, Recent, No space), new, open registered folder; the app opens here (no login) | Choose a folder of the projects root, not an arbitrary host path |
| `/spaces/$spaceId` | Active projects of one space ([glossary](GLOSSARY.md)); add/move projects, create a project inside it, rename, delete | Deleting leaves its projects without a space |
| `/library` (`?add=` opens the import on a link) | Global reference bank and the research inbox, in one table with a resizable detail beside it (views: All, In use, Unused, No PDF, Proposals; one Filters menu; sortable, resizable and hideable columns): import (link/paste/upload → preview → all-or-nothing apply → optionally use the result in a project; a link is looked up by DOI and placed against the library so an article is registered once, [ADR-0009](adr/ADR-0009-reference-from-link.md)), export, detail with BibTeX editing and delete, use in projects ([ADR-0007](adr/ADR-0007-projects-workspaces-library.md)) | Using, editing or deleting a reference regenerates the `pliego.bib` of the projects that use it |
| `/projects/$projectId/research` (`?view=`, `?open=`; `/research` leads to the one used last) | Research of a project: articles, matrix, gaps and searches in one table; an article opens over it, a finding or a search beside it ([RESEARCH.md](RESEARCH.md) §6) | Sidebar, `G I` or the project menu; only a person decides, and the last decision can be undone |
| `/archive`, `/trash` | Archived and trashed projects; restore, empty trash (unregisters, files stay) | — |
| `/projects/$projectId` | Editor: explorer, editor and PDF | Save/compile/recover; switching project releases lease |
| `/config` (`/settings` redirects; `?s=` opens a section) | Index of sections (Appearance, Editor, Sidebar, Git, Agents (MCP), About), one section at a time, settings search | Installation config and Agents (MCP) |
| `/projects/$projectId/settings` | Root, engine, trust, auto build | Trust only by human, validation before executing |

Tabs, PDF, builders, outline, Git and proposals are editor panels/dialogs, not independent routes. Recent and project selector have empty/loading/error states. Deep links contain ID, never absolute path. Save state in backend and UI; browser back/forward does not delete draft.

```mermaid
flowchart TD
  Start[CLI instance up] --> Projects[Projects]
  Projects --> Create[Create / open mounted folder]
  Create --> Recovery{Pending drafts?}
  Recovery -->|Yes| Compare[Review and restore]
  Recovery -->|No| Editor[Editor]
  Compare --> Editor
  Editor --> Edit[Edit and save]
  Edit --> Build[Compile manual / auto]
  Build -->|OK| PDF[PDF and SyncTeX]
  Build -->|Error| Logs[Diagnostics and last PDF]
  Logs --> Edit
  PDF --> Edit
  Editor --> Git[Local Git]
  Editor --> Builders[Equation / Table builder]
  Builders --> Edit
  Editor --> Approve[Review agent patch]
  Approve --> Edit
```

## 2. Startup and projects (FR-01/16/19)

1. User runs `latexws instance init`, configures mount, `instance up` and `doctor`; UI reports whether API/worker/TexLab/Git are ready. Without worker, editing continues.
2. Open `http://127.0.0.1:8080` (Docker) or `http://127.0.0.1:5173` (dev); the app opens on `/projects`. There is no login ([ADR-0006](adr/ADR-0006-local-no-auth.md)).
3. Create: name, relative path, minimal template and root `main.tex`; reject non-empty folder. Open: list mount folders, select project, existing root; if root is ambiguous, ask for it.
4. Register → SQLite metadata; acquire editor lease; opt-in trust to run toolchain and Git. Untrusted project allows text inspection and editing, not external processes.
5. Recover session: tabs, cursor, panels and drafts; compare base hash with disk. Restore into buffer or save copy; never overwrite on open. If another tab holds the lease, read-only view or take control after warning.
6. Lazy Explorer, open `.tex`/`.bib`/UTF-8 text, asset preview allowed, create/rename/delete with confirmation; dirty drafts block destructive operations until resolved. Do not rewrite `\\input` automatically. Closing project keeps draft; removing from recent does not delete directory.

## 3. Editing, LSP and external changes (FR-02–05/09/10/12)

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web/CodeMirror
  participant API as FastAPI
  participant L as TexLab
  U->>W: Opens document
  W->>API: GET document
  API-->>W: text, ETag
  W->>API: didOpen/didChange via WS
  API->>L: LSP with version
  L-->>API: completion/diagnostics
  API-->>W: versioned result
  W->>API: PUT draft after debounce
  U->>W: Save
  W->>API: PUT document If-Match
  alt Hash matches
    API-->>W: 200 + new ETag
  else File changed
    API-->>W: 409/412 conflict
    W-->>U: compare, reload, save copy
  end
```

- Completion from keyboard or context, discard stale responses; sanitized hover docs; multiple definitions/references → panel and jump to file/line; location history.
- Outline updates per version. LSP and build problems have source and freshness badges.
- Changes outside the browser (IDE/CLI/MCP): watcher/commit event; clean buffer reloads; dirty buffer keeps content and shows diff. Reconnect fetches full state if there was an event gap.
- Offline API: editing of the open document continues, local IndexedDB draft; no saving to disk/compiling. Reconnect verifies base hash, sends draft and updates lease. Unexpected close does not depend on `beforeunload`.

## 4. Build and PDF (FR-06–09)

```mermaid
sequenceDiagram
  participant UI as UI/CLI/MCP
  participant API as API
  participant Q as Spool
  participant W as Worker
  UI->>API: POST builds (idempotency key)
  API-->>UI: 202 build id
  API->>Q: snapshot + ready
  W->>Q: read manifest
  W->>W: latexmk / validate output
  W->>Q: logs, heartbeat, result
  API->>Q: reconcile and copy artifact
  API-->>UI: events + GET status
  UI->>API: GET PDF by artifact id
```

1. Select engine and root. Manual: UI suggests saving everything; auto after save, debounced. Trust required. If dirty from terminal, error, or explicit saved-only with PDF marked outdated.
2. Show queued/preparing/running/validating, live logs, cancel button. On reconnect, GET status/logs by offset; do not lose durable state.
3. Success → load candidate PDF, keep position, update only if valid. Failed → Problems panel and logs; last valid PDF remains available. Without previous, empty state with compile action.
4. Forward: cursor → request with artifact_id/hash; if revision matches, scroll and highlight box. Inverse: explicit click (and keyboard alternative) → PDF coordinates → file/line. If stale, offer save/compile; no false jump.
5. Export PDF copy via download. Zoom, search, rotate, paginate and fit width without affecting sync coordinates.

## 5. Bibliography, equations and tables (FR-11/13/15)

Bib panel: search by key/author/title/year; open entry; create article/book entry with key and field validation, registered in the library and used in the project ([ADR-0010](adr/ADR-0010-library-first-references.md)); insert citation at current selection. Pliego adds nothing to a project `.bib`; "Pasar a la biblioteca" moves the project's own entries there (review → import → use → remove from the `.bib` buffers and load `pliego.bib`, as undoable unsaved edits). The Project tab does not query DOIs; in the Library tab, "add from the library" takes a link, a DOI or an arXiv id and registers the article in the library on its way to the project ([ADR-0009](adr/ADR-0009-reference-from-link.md)). If parser does not recognize an entry, keep bytes and offer to open source.

The panel has two sections ([ADR-0007](adr/ADR-0007-projects-workspaces-library.md) phase 3) and opens on **Biblioteca** unless the project still has entries of its own: **Proyecto** (the project's own `.bib` entries, with "Añadir a la biblioteca" per entry and "Pasar a la biblioteca" for all) and **Biblioteca** (library references the project uses, through the generated `pliego.bib`). A key in both is a conflict. From Biblioteca: cite, remove from the project, "Añadir de la biblioteca" (search → add, or add and cite). It also shows the state of `pliego.bib`: modified → "Pasar ediciones a la biblioteca" or "Restaurar"; missing/stale → regenerate; unavailable → explanation; root `.tex` not loading it → one-click insertion of `\addbibresource{pliego.bib}` / `\bibliography{…,pliego}` as a single undoable edit (save to apply). Completion inside `\cite{…}` also offers library references; picking one uses it in the project.

```mermaid
flowchart LR
  Link[Link, DOI or bookmarklet] -->|Crossref / DataCite, in the browser| Library
  Library[/library: import, edit, export/] -->|Usar en proyecto| Usage[(project_reference)]
  Panel[Editor panel · Biblioteca] -->|add / cite / completion| Usage
  Usage --> Gen[pliego.bib regenerated]
  Gen -->|edited on disk| Choice{Restaurar or pasar ediciones}
  Gen --> Root{root .tex loads it?}
  Root -->|no| Insert[One undoable edit in the buffer]
```

Builders: open from toolbar or selection; freeze range and version; MathLive equation with inline/display/equation mode or editable table with rows/columns/alignment/style. Preview code and package dependencies. Confirm insertion only if version matches (otherwise ask for new location); a single undo operation. Cancel does not mutate. Compile to validate actual output.

## 6. Git (FR-14)

Source Control panel → detect trusted repo → explicit init if none exists → status → diff → selective stage/unstage → local commit with message and configured identity → history. No commit if pending patch proposal touches same files without resolution; dirty buffers are not disk and must be flagged. Show detached HEAD/conflicts; block unsupported actions. No push/pull, reset or hook execution.

## 7. CLI and MCP (FR-17/18)

```mermaid
flowchart TD
  Agent[Agent via latexws-mcp --project] --> Read[Read resources and diagnostics]
  Read --> Proposal[Propose patch + hash]
  Proposal --> Review[Human reviews diff web / CLI]
  Review -->|Rejects / expires| End[No write]
  Review -->|Approves| Apply[Apply with --allow-apply]
  Apply --> Check{Hash and dirty valid?}
  Check -->|No| Conflict[Conflict, new proposal]
  Check -->|Yes| Event[Save and emit event]
  Event --> Build[Build if authorized]
  Build --> Read
```

CLI: `project list`, `file read`, `file write --if-match`, `build start --wait`, `build logs --follow`, `pdf download`, `git status`; `--json` machine-readable, exit codes. Human CLI with hash can write without proposal; the API refuses that endpoint to a client declaring itself `mcp` (best-effort guard rail, not a boundary). CLI manages local Compose lifecycle only; do not expose it to the agent. The MCP adapter is launched per project with `latexws-mcp --project NAME [--allow-propose] [--allow-apply] [--allow-build] [--allow-git-read]` (Settings > Agents (MCP) generates the config); it is read-only by default and tools not allowed are not listed. Agent: `get_project`, `read_file`, `get_diagnostics`, `propose_patch`, `apply_patch`, `start_build`, `get_build`; all bound to the project given with `--project`. An approved proposal does not authorize future changes. Stopping or reconfiguring the adapter removes the agent's tools; audit records the declared client kind and label. No shell commands, access to drafts, trust elevation or Git mutations via MCP.

## 8. Recovery cases

| Case | Result |
|---|---|
| Backend restarts | New WS epoch, reload states, LSP reinitializes, drafts recoverable |
| Worker dies | Build interrupted after reconciling; do not delete last PDF, retry on return |
| Mount missing | Read-only metadata and a projects-root error (`PROJECTS_ROOT_UNAVAILABLE`); do not silently create a substitute path |
| Disk full | Save fails without deleting original; local draft and quota warning |
| API refuses a request (403 cross-origin or Host rejected) | Show the error, keep the buffer and drafts; mutations stay blocked until the cause is fixed (for example opening the app through an unsupported address) |
| CAS conflict | Keep proposal/draft, refetch and resolve diff |
| Corrupt PDF | Do not replace valid preview; visible error |
| External project deleted | Mark inaccessible; keep recovery until explicit action |

All steps for destructive actions, agent approval and errors must be reachable by keyboard; validate flows against PRD and E2E tests.
