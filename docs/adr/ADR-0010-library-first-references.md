# ADR-0010 · References are written to the library

**Status:** accepted · **Date:** 2026-12-22 · **Scope:** `apps/web` (editor reference panel), `tests/e2e`, docs

**Supersedes in part:** [ADR-0007](ADR-0007-projects-workspaces-library.md) §3 and its phase 3 notes,
where "Nueva entrada" appended to a project `.bib`; PRD FR-11 ("create basic entry" in the `.bib`).
Builds on [ADR-0009](ADR-0009-reference-from-link.md) §6–7.

## Context

ADR-0007 made the library the source of truth and kept a second door: "Nueva entrada" in the
editor wrote to the project's own `.bib`, and a project registered with its own `.bib` kept its
references there, with "Add to library" entry by entry. The owner's rule is that the library is
where every article a project uses is registered. With two doors the library does not show
everything that is cited, the same article ends up in several files, and a key can mean one thing
in a project and another in the library.

A project folder is a plain folder: a `.bib` can be edited by hand, arrive with Git or be written
by another tool. That cannot be prevented, only detected.

## Decision

1. **Pliego writes references to the library only.** "Nueva entrada" (an article or a book typed
   by hand, for what has no link or DOI) creates the reference in the library and uses it in the
   project, so it reaches the generated `pliego.bib`. It is reachable from both tabs of the
   reference panel; in "add from the library" as "write the entry by hand". Pliego adds nothing
   to a project's own `.bib` files. A key the project or the library already has is refused.
2. **The panel opens on the library.** The *Biblioteca* tab is the default; the *Proyecto* tab is
   the default only while the project still has entries in `.bib` files of its own (or their index
   failed to load), and it says so, with the action below.
3. **"Pasar a la biblioteca" moves a project's own entries**
   (`features/bibliography/lib/move.ts`, `MoveToLibraryDialog`). It shows the import review
   first; then, in this order:
   1. imports the entries into the library (the existing import, all or nothing);
   2. uses in the project the references that landed, which generates `pliego.bib`;
   3. removes the moved entries from the `.bib` buffers and makes the root `.tex` load
      `pliego.bib`, each file as **one undoable edit, left unsaved**.

   The library is written before any project file changes, so stopping halfway never loses a
   reference; running it again finishes what is missing (it asks the library how things stand
   before writing, so nothing is imported twice).
4. **An entry moves only if it keeps meaning the same under its own key.** The citations of the
   project name keys, and the move does not rewrite `.tex` citations. So these stay in the
   project's `.bib`, each counted with its reason:
   - a conflict the user skips (the key, or the article's DOI, is another reference in the
     library). "Replace" moves it and changes that reference for every project that uses it;
   - an entry whose values use abbreviations (`@string`) defined in the file;
   - an entry that inherits from another (`crossref`, `xdata`);
   - a second entry with a key the project already has, and anything the parser reports as
     malformed.
5. **What cannot be prevented is still detected.** A key defined both in a project `.bib` and in
   `pliego.bib` remains a library conflict in the panel, and an edit of `pliego.bib` on disk is
   still offered for adoption or restore (ADR-0007 §3).

## Consequences

- A project that moves everything keeps its emptied `.bib` (comments and `@string` included) and
  its `\bibliography{refs,pliego}`; removing the old file and its name is left to the user.
- Until the edited buffers are saved, the disk still has the entries in both files; the panel
  reports them as conflicts and the result of the move says which files to save.
- The move is not undone by undoing the edits: the references stay in the library and in use.
  Undoing only brings the entries back to the `.bib`, where they conflict until removed from the
  project in the *Biblioteca* tab.
- Moving more than one project with the same key for different articles leaves the later ones as
  conflicts: the first to arrive keeps the key. Renaming a key together with its citations is not
  part of this decision.
- `appendEntry` and the insertion planner of the old "Nueva entrada" are gone.

## Alternatives considered

- **Keep both doors.** No cost, and the library never reflects what is cited.
- **Stop loading the project's `.bib` instead of editing it** (swap `refs` for `pliego` in the root
  file). It keeps the old file as a backup, but only works when every entry can move; with one
  conflict it would need the other path anyway.
- **Mirror every project `.bib` into the library automatically.** No file is touched, but it needs
  server-side synchronisation and a policy for the same key defined differently in two projects.
