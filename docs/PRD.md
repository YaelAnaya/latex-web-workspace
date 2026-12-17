# Product Requirements Document (PRD)

**Version:** 0.2.0 · **Status:** proposal for review · **Product:** LaTeX Web Workspace

## 1. Problem and value proposition

Writing complex documents in LaTeX requires switching between code, build tools, reading the PDF, bibliography and editing difficult structures. The product brings these processes together in a local workspace, preserving the expressiveness of the source code. It does not aim to replace the LaTeX language or turn LaTeX into a proprietary format.

Main users: engineering and graduate students, researchers and technical authors with multi-file projects. Secondary user: beginner who needs templates and builders without giving up the ability to edit code. Jobs to be done: start a document without manually configuring an IDE; detect errors and fix them with context; navigate from source to result and back; insert equations/tables; keep a change history.

## 2. Goals and scope

- Complete the cycle create/open → edit → compile → review → fix without leaving the app.
- Keep projects portable and allow offline work with tools and packages already installed.
- Make compilation failures or auxiliary processes neither block the editor nor destroy changes.
- Provide real semantic assistance via LSP, not static lists presented as contextual autocompletion.

FR-01 to FR-19 are all required for the MVP. P0 = core and security; P1 = essential for the final release, implementable after the core. Personal installation, multiple registered projects and one workspace visible per tab; one writer editing session per project, with programmatic clients subject to review conflicts. Local Git only. Not part of the MVP: collaboration, cloud/sync, multi-user accounts, built-in AI inference, marketplace, TeX package manager, visual editing of the whole document, merge/rebase, remotes, bibliography with DOI/web services, Office/Markdown import, export other than the compiled PDF, compilation of untrusted projects or configuration of arbitrary commands.

## 3. Functional requirements and acceptance

| ID / priority | Requirement and behavior | Verifiable acceptance criterion |
|---|---|---|
| FR-01 P0 | Projects and files: create from a minimal template in a new/empty directory; open an existing folder inside the mounted root; select TeX root; lazy tree, open, create, rename, delete with prior confirmation, tabs, save/save all and detection of external changes. | Open a project with `main.tex`, `chapters/` and `refs.bib`; edit and save without modifying other files; detect external modification and offer reload/keep/compare; prevent escapes from the root. Deleting/renaming requires resolving affected buffers; includes are not rewritten automatically. |
| FR-02 P0 | Editor: `.tex`, `.bib`, UTF-8 text, command highlighting, comments, groups, math and BibTeX entries, line numbers, search/replace, undo/redo, basic indentation. | Fixture with Unicode, CRLF and comments is preserved on save; replace is reversible; tabs keep cursor and scroll. Unsupported format shows a warning without overwriting bytes. |
| FR-03 P0 | LSP autocompletion: commands, packages, labels, citation keys and macros according to capabilities and context; activation on typing or Ctrl/Cmd+Space. | In a fixture project, a user-defined macro and citation key appear when appropriate; accepting a completion applies valid edits; responses from outdated versions do not change the buffer. |
| FR-04 P1 | Hover: documentation/summary of symbols when TexLab provides it; accessible and sanitized tooltip. | Hover over a known symbol shows the content returned by LSP; without information it does not invent documentation; links are not executed or opened without explicit action. |
| FR-05 P1 | Definitions and references: jump to file locations, back/forward history, panel with multiple results. | Navigate from `\ref` to the label in another file and find references; F12 and contextual action; external targets are blocked or shown without access according to policy. |
| FR-06 P0 | Manual and automatic compilation after save with debounce; explicit root and engine, cancellation, coalescing queue, last valid PDF. | Compile a multi-file project with bibliography; multiple quick saves do not launch concurrent processes; failure keeps the previous PDF with a warning; cancel ends the process tree. |
| FR-07 P0 | PDF viewer: virtualized pages, zoom, fit to width/page, navigation, text selection/search, update without losing position when possible, and export copy. | Compile a multi-page PDF, search text, change zoom and update; if the number of pages decreases the index is clamped; a corrupt PDF does not replace the valid view. |
| FR-08 P0 | SyncTeX: source → PDF from cursor and PDF → source via explicit action; works with included files, zoom and rotation. | Multi-file fixture: move to the correct box and return to the file/line; geometric tolerance and cases defined in TRD; if source/PDF do not match, warning and recompile action, without a misleading jump. |
| FR-09 P0 | LSP and build diagnostics, severities, location when available, filter, navigation, incremental stdout/stderr logs. | A reproducible LaTeX error appears and allows going to the line if known; messages from an old version marked obsolete; errors without location visible; a new build clears previous build diagnostics, not LSP ones. |
| FR-10 P1 | Outline: hierarchy of chapters/sections/subsections, symbols of the active document and navigation; root/other files via tree. | Create a section in an unsaved buffer, wait for the semantic update and navigate; if TexLab does not offer sufficient hierarchy, a limited parser adapter with tested cases and a scope label. |
| FR-11 P1 | Bibliography: list/search `.bib` entries, show key/author/title/year; create basic entry, validate unique key within the indexed set, insert `\cite{key}` with command selection, open in editor. | Add article and book with minimal fields, escape text values, preserve unknown entries, insert citation and compile BibTeX/Biber fixture. No reserialization of the whole file nor DOI resolution. |
| FR-12 P0 | Sessions: recents, tabs, active file, positions, layout and unsaved drafts after unexpected close. | Close or terminate the browser after persisting a draft; restart browser and backend, compare with disk, restore without silently overwriting; cancelling restore keeps the recovery option. |
| FR-13 P1 | Equation builder: edit formula with keyboard/MathLive, symbols, fractions, matrices, roots, preview and generated LaTeX; insert inline/display/equation; selection editing compatible with confirmation. | Create fraction/matrix, insert at the original location as one undoable transaction; cancel does not modify the file; if selection changed, revalidate; report unsupported commands and keep the original. |
| FR-14 P1 | Git: detect repo at root, explicitly initialize, current branch, status, diff, stage/unstage per file and local commit; view recent history. | In a fixture repo, modify, view diff, selective stage and commit with configured identity; unstaged changes are preserved; conflicts/detached HEAD are shown with restrictions. No destructive reset, push, pull or credential handling. |
| FR-15 P1 | Table builder: rows/columns, optional header, alignment, cell editing, borders, caption/label and `tabular` or `table` output; optional booktabs mode. | 3x4 table with special characters generates compilable code; warn about the `booktabs` requirement; cancel does not alter the source; insert as a single undo operation. No import of arbitrary tables, cell merging or longtable in MVP. |

| FR-16 P0 | Versioned API, local-only access (no authentication, same-origin on loopback), OpenAPI and WebSocket with events and reconciliation. | A request with a foreign Host or Origin fails; a local client reads and saves with revision; after disconnection it recovers state via REST. CI detects contract drift. |
| FR-17 P1 | Installable CLI: start/stop local instance via explicit Compose, doctor, projects, files, build, logs, PDF and local Git. | From the terminal, register a mounted project, modify a file with expected hash, compile, get the PDF and receive a non-zero exit code on error. JSON mode without logs on stdout. |
| FR-18 P1 | MCP stdio for agents: read resources and tools, proposal and controlled application of changes, compilation, diagnostics and Git status. | An agent launched read-only does not modify files; `--allow-propose`/`--allow-apply` plus explicit human approval allow a patch with precondition; UI receives the changes; stdout contains only MCP messages. |
| FR-19 P0 | Reproducible Docker Compose, persistent volumes, toolchain embedded in a worker without network and without mounting the original workspace. | Install on a clean machine with Docker; compile fixture without TeX on host; restart without losing files or drafts; worker cannot access DB, secrets or network. |
| FR-20 P1 | Project organisation ([ADR-0007](adr/ADR-0007-projects-workspaces-library.md)): workspaces as named groups, a project in at most one workspace; archive (hidden from active lists, still opens) and trash (reversible; deleting only unregisters, files stay on disk); create a project directly inside a workspace; bulk move/archive/trash. | Create a workspace, create a project inside it in one step and move another project into it; the sidebar count, the workspace page and the "No workspace" tab agree; deleting the workspace leaves its projects without one; a failed bulk action changes nothing. |
| FR-21 P1 | Reference library ([ADR-0007](adr/ADR-0007-projects-workspaces-library.md)): a global bank of references with stable identity; import/export BibTeX with de-duplication; edit entries; a project uses references explicitly and Pliego keeps a generated `pliego.bib` in it; send a project `.bib` entry to the library. | Import a `.bib`, use two references in a project by citing them, compile with BibTeX and Biber fixtures; edit a used reference and the project's `pliego.bib` updates; an external edit of `pliego.bib` is detected and not overwritten silently; the project compiles outside Pliego. No DOI or web lookup. |

## 4. Non-functional requirements (initial targets)

| ID | Objective / measurement method |
|---|---|
| NFR-01 | Interaction: p95 latency from keystroke to visual update ≤ 50 ms on a 5,000-line fixture, without UI blocking by processes. |
| NFR-02 | Open a 1,000-file workspace p95 ≤ 2 s on local SSD, excluding LSP initialization. LSP ready p95 ≤ 5 s on fixture after launch; assistance ≤ 500 ms p95 in warm state, if the server allows it. |
| NFR-03 | First-page render p95 ≤ 1.5 s from a valid 100-page/20 MB PDF; deferred rendering of the rest. |
| NFR-04 | Recovery: drafts persisted with 1 s debounce and loss target ≤ 2 s under normal disk conditions; no guarantee against power loss before persistence. |
| NFR-05 | Security: zero arbitrary commands in API, CLI and MCP, access limited to the workspace, explicit root, trust before execution, no exposure of environment secrets. |
| NFR-06 | Offline: edit/compile fixture with already installed packages, view PDF, local Git and builders without network. |
| NFR-07 | Accessibility: critical flows operable by keyboard, visible focus, interface texts with AA contrast, adjustable sizes, states not dependent on color. |
| NFR-08 | Portability: smoke suite on macOS, Windows and Linux; Unicode paths/spaces; no data loss on conflicts, close and cancellation. |

Measure on hardware documented per platform (SSD, 16 GB RAM target, browser, Docker runtime and registered tool versions). Latencies are targets, not observed results. Do not set a SLA for compilation duration: it depends on size, engine and packages.

## 5. Product validation metrics

Usability tests with 5–8 target users, without automatic telemetry: ≥80% complete the create/compile/fix flow without assistance; ≥80% locate the error from the panel; ≥80% insert a valid formula and table; zero data losses in critical tests. Measure time to first PDF when Docker images and toolchain are already available, target median ≤ 2 min. Record issues and adjust the interface; exploratory sample, not statistical inference.

## 6. Release gates

All FR-01 to FR-19 approved, critical NFRs for security/recovery/accessibility verified, multi-file fixtures with bibliography, platform matrix, absence of critical defects, installation and troubleshooting instructions, licenses, Docker images and installable CLI package. MVP success is not declared with mocks alone.

## 7. Deployment scope and agent controls

Personal MVP on loopback, not a public or multi-tenant service. Projects are folders of a root explicitly shared (bind mount); importing from other locations requires copying to the directory or reconfiguring the mount on the host. The browser cannot access arbitrary host paths. There is no authentication ([ADR-0006](adr/ADR-0006-local-no-auth.md)): access is limited to loopback and the same origin, and the model assumes a single-user machine. Agent changes go through an MCP adapter bound to one project and to the capabilities enabled with `--allow-*` flags, with approval of each patch by a human in the UI or CLI, without generic shell execution; these limits constrain the agent's tool surface, not an agent that also has shell access. Compilation requires trust granted by a person; the MCP adapter has no trust tool. Behavior regarding external files and dirty buffers is governed by TRD. Secure compilation of hostile TeX code is not promised.
