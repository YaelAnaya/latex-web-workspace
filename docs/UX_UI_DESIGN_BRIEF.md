# UX/UI Design Brief

**Version:** 0.2.0 · **Objective:** professional web interface oriented to desktop, minimalist and writing-centered; inspired by the density and hierarchy of modern code editors, without copying their identity.

## 1. Principles

- The code and PDF take up most of the space. Show controls relevant to the context, not a metrics dashboard.
- The user always identifies the active file, unsaved changes, compiled root and PDF freshness.
- Frequent operations via keyboard; destructive actions with specific confirmation; waiting states do not block editing.
- Light-first design with an equivalent dark theme, subtle borders, no decorative shadows, legible typography and density tuned for desktop. The interface is written in English first (the source language and the default, [ADR-0008](adr/ADR-0008-vocabulary.md)) and translated to Spanish through typed translation keys; the vocabulary is in [GLOSSARY.md](GLOSSARY.md).

## 2. Editor

```text
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Project ▾         main.tex ▾        [▶ Build]    [Auto ○]      [ƒx] [▦] [⚙]          │
├────┬──────────────────┬─────────────────────────────┬────────────────────────────────┤
│ ▣  │ EXPLORER         │ main.tex ● | refs.bib ×     │ PDF    1 / 8   − 100% +  ↔     │
│ ≡  │ + file       ... │─────────────────────────────│────────────────────────────────│
│ ♧  │ ▾ chapters       │  1  \documentclass{article} │           ┌──────────┐         │
│ ⚑  │   intro.tex      │  2  \begin{document}        │           │  Title   │         │
│    │ main.tex         │  3  \section{Introduction}  │           │          │         │
│    │ refs.bib         │  4  ...                     │           │  PDF     │         │
│    │                  │                             │           │          │         │
│    │                  │                             │           └──────────┘         │
│    │                  ├─────────────────────────────┴────────────────────────────────┤
│    │                  │ Problems (2) | Build log | References            −    ×      │
│    │                  │ Error · chapters/intro.tex:12 · Undefined control sequence   │
├────┴──────────────────┴──────────────────────────────────────────────────────────────┤
│ Git: main   | TexLab ready   | pdfLaTeX   | Ln 12, Col 4   | UTF-8   | Build: stale  │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

Schematic wireframe; not a high-fidelity visual design. Top toolbar 48 px; activity rail 44 px; default sidebar 248 px (180–420); status bar 24 px; default bottom panel 180 px (96–420); editor/PDF split 50/50 with a minimum of 320 px per pane. Accessible resizers, persisted; show/hide button for sidebar, PDF and bottom panel. Target minimum window 900×600; at reduced width collapse the sidebar and offer editor/PDF toggling without losing state. Not a full editing mobile interface; informational status on small screens.

### Views and components

| View/component | Content and behavior |
|---|---|
| Welcome | Recent files with name/path/date, Create, Open, discreet toolchain status. Empty: template and open existing. |
| Toolbar | Project/close, root selector, build button, auto, cancel while running, insert menu, settings. Engine and version visible in status bar. |
| Activity rail | Explorer, Outline, Bibliography, Source Control; Lucide icons with labels/tooltip. Selection by icon and title. |
| Explorer | Tree with 16 px indentation, lazy expand, file icons, context menu, dirty badges and clear operations. |
| Editor | Horizontal scrollable tabs, dirty dot, close, gutter with diagnostics; CM6; context menu for definition/references and sync. |
| PDF | Compact toolbar, page, search, zoom, fit, export, sync; stale state persistent. White pages even in dark theme. |
| Bottom panel | Problems, Build log, References; counters, filters, navigation, selectable text, optional follow tail. |
| Outline | Tree of sections/symbols, active selection and update per version; empty with explanation. |
| Bibliography | Search, list key/title/author/year, open source and insert citation, Add entry dialog. |
| Source control | Branch, staged/unstaged/untracked, read-only diff, stage/unstage, commit and recent revisions. |
| Settings | General, Editor, Toolchain, Build, Appearance, Agents (MCP), Project Trust; settings with global/project scopes visible. |

## 3. Proposed design system

Tailwind 4 + shadcn/ui; semantic CSS tokens, no hardcoded colors in features. Lucide icons 16/18 px. Typography: system UI (13 px base, 12 px secondary, 14 px section heading, 20–24 px welcome), editor monospace system fallback (14 px, line-height 1.6), font size 10–24 px adjustable. Spacing 4/8/12/16/24/32; radius 4–6 px on controls, 8 px dialogs; border 1 px. Hover/active/focus distinguishable; motion 100–150 ms for UI only, respect reduced motion.

| Token | Light initial | Dark initial |
|---|---|---|
| background | #FFFFFF | #18181B |
| surface | #FAFAFA | #202024 |
| muted | #F4F4F5 | #27272A |
| border | #E4E4E7 | #3F3F46 |
| foreground | #18181B | #FAFAFA |
| muted foreground | #52525B | #A1A1AA |
| primary | #2563EB | #93C5FD |
| primary foreground | #FFFFFF | #172554 |
| error | #B91C1C | #FCA5A5 |
| warning | #92400E | #FCD34D |
| success | #166534 | #86EFAC |

Starting values subject to contrast measured per combination, not WCAG certification. Code with specific tokens (`command`, `comment`, `math`, `string`, `delimiter`, `citation`); distinguish diagnostics by underline/icon in addition to color. Do not use shadows except if an overlay requires accessible separation. Focus ring 2 px visible, toolbar controls at least 28×28, hit areas 32 px when possible, menus with text.

## 4. Visual builders

Both builders are one dialog of three steps with a fixed size (736×512, smaller on small windows): one decision per view, and nothing moves while editing. Content scrolls inside the step; long text is truncated with its full value at hand. Messages (missing package, validation, undo, document changed) use one reserved footer line, one at a time, with their action. The step list is free navigation, not a gate. Cmd/Ctrl+Enter inserts from any step, or goes to what is missing. Escape closes submenus and then the dialog; closing with edits asks first; focus returns to the editor.

### Equation Builder

1. **Template**: blank or a common shape with empty boxes. Replacing a written formula can be undone.
2. **Formula**: MathLive field over a strip of symbols of constant height (structures, Greek, relations, operators). A toggle swaps the field for its LaTeX; it is also the fallback when MathLive cannot load. Unsupported macros are reported, never converted.
3. **Placement**: inline / display / numbered, each drawn with the formula. The proposal follows the cursor (inside a sentence or on its own line). Numbered accepts a label.

Editing a selected expression opens on step 2. MathLive's own keyboard stays off.

### Table Builder

1. **Size**: 8×8 picker, exact numbers, or paste cells from a spreadsheet.
2. **Content**: editable grid with arrow, Tab and Enter navigation. The header of each row and column holds its actions (align, insert, delete); + adds at the edges. A bar shows the full text of the active cell and marks it as raw LaTeX. Deleting text is immediate and can be undone.
3. **Style**: lines (booktabs / grid / none), header row, floating table with caption and label, beside an approximate preview or the generated code. The PDF is the reference for the final look.

## 5. Shortcuts and accessibility

| Action | Proposal |
|---|---|
| Open project | Open action (configurable shortcut; the browser may reserve Ctrl/Cmd+O) |
| Save / Save all | Ctrl/Cmd+S / Ctrl/Cmd+Shift+S |
| Build | Ctrl/Cmd+Enter |
| Autocomplete | Ctrl/Cmd+Space (menu alternative if the OS intercepts) |
| Definition / References | F12 / Shift+F12 |
| Find / replace | Ctrl/Cmd+F / Ctrl/Cmd+H or validated macOS alternative |
| Forward SyncTeX | Toolbar action and Ctrl/Cmd+Shift+Enter (validate collisions) |
| Inverse SyncTeX | Alt+Click on PDF + keyboard action «Go to source from selected point» |
| Undo / redo | Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z |
| Delete line | Cmd+Backspace (only the selection, if any) / Shift+Cmd/Ctrl+K |
| New line below / above | Alt+Enter / Shift+Alt+Enter |
| Move / duplicate line | Alt+Up/Down / Shift+Alt+Down |
| Bold / italic / inline math (toggle) | Ctrl/Cmd+Shift+B / I / M |
| Location navigation | Alt+Left/Right (adapt if OS intercepts) |

The full list is in the ⋯ panel → Keyboard shortcuts. Shortcuts are not OS-global; a single keymap per context, without conflict with MathLive/CM6 or native shortcuts. All with equivalent menu item. Focus trap in dialogs, aria-live for build status without announcing every line, tree/tablist/grid semantics, labels on icon buttons, escape and focus restoration. The viewer will have a text layer and accessible page navigation; validate limitations of PDFs without structure. Testing with VoiceOver/NVDA and keyboard. Do not rely only on drag (resizers with arrows and controls). Support UI zoom and fonts; verify 900×600.

## 6. Error states and microcopy

| Case | Text / action |
|---|---|
| TeX missing | «The build worker is not available. You can keep editing.» View status / retry |
| LSP down | «LaTeX assistance unavailable. Editing still works.» Retry |
| Build fails | «Build finished with errors. The last valid PDF is kept.» View problems |
| PDF stale | «This PDF does not include recent changes.» Build |
| Sync stale | «The location corresponds to another revision of the file.» Save and build |
| External conflict | «The file changed outside the editor.» Compare / Reload / Keep copy |
| Draft | «We found unsaved changes from your previous session.» Review / Later |
| No Git | «Git is not available in the backend.» View status; do not show remote actions |

## 7. Design deliverables and validation

Before implementing complex screens, prepare wireframes of Welcome, Editor, Build error, Recovery, Git, Equation and Table; component and state variants; optional navigable prototype. No Figma files are included in this specification. Criterion: traceable APP_FLOW flows, defined error states, verified contrasts, usable keyboard navigation and recovery. Validate with 5–8 users per PRD; iterate before publishing Docker images.

## 8. Web-version-specific interactions and agents

- Welcome: server folder selector limited to registered root; do not use native browser dialog to promise arbitrary host access. Show relative path and mount status; option to copy import instructions.
- Connection: connected/reconnecting/offline indicator; local editing and IndexedDB draft on disconnection, disk save and build disabled. On reconnect compare revisions before sending changes.
- Agent activity: secondary panel with the declared client kind and label, operation, project, time and diff. Change proposals appear with Approve/Reject; approval bound to hash and patch, expires. Do not bulk-approve by default.
- If affected file has an unsaved draft: «Save or resolve your changes before applying the proposal». The agent does not replace buffers. Clean tabs reload while keeping selection when possible.
- Settings > Agents (MCP): no tokens. Pick a project and capabilities (read-only by default; propose, apply, build, git read as checkboxes); the panel shows the command `latexws-mcp --project <name> [--allow-propose ...]` and a generated, copyable MCP client config snippet for that project, plus example CLI commands and the honest note that an agent with shell access can call the API directly. There is no login screen and no Sign out.
- New states: build worker offline, request refused by the access guard (403), 409 conflict, incompatible client version, quota limit, expired approval. Errors keep editing and the last valid view.
- Browser keymap: do not depend on reserved shortcuts (F12, Ctrl/Cmd+O, Ctrl/Cmd+S, navigation); test and provide visible alternatives. Avoid `beforeunload` as the only recovery.

Also validate from two tabs, terminal and agent running simultaneously; focus and accessibility of the diff dialog, and recovery after backend crash.
