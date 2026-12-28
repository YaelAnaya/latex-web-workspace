# ADR-0008 · One vocabulary: spaces, and English as the source language

**Status:** accepted · **Date:** 2026-12-22 · **Scope:** every app and package (names only)

**Supersedes in part:** the vocabulary table of [ADR-0007](ADR-0007-projects-workspaces-library.md) §1.

## Context

ADR-0007 gave "workspace" one meaning (a group of projects), but the word kept three more: the
mounted directory (CLI flags, an error code, a doctor check), the screen of an open project (about
400 translation keys under `workspace.*`, `EditorWorkspace`) and the product name. In most editors
"workspace" also means "the thing I have open", which here is a project, so the UI needed to
explain the word with another one ("only the group is deleted") and contradicted itself: one
dialog said a project could be in several workspaces, another that it is in exactly one.

Separately, the UI was written in Spanish first and the code in English, and the two drifted:
a panel called "Citas" in a feature called `bibliography`, "Historial" for `git`, two words for
settings.

## Decision

1. **"Workspace" is retired, not reassigned.** Each of its meanings gets its own word
   ([GLOSSARY.md](../GLOSSARY.md)): **space** (the group), **projects root** (the mounted directory),
   **editor** (the screen), **project folder** (one project's directory).
2. **The group is a space**, in the UI and in the code: `/spaces`, `Project.spaceId`,
   `POST /projects/batch/space`, `GET /projects?space=none`, error codes `SPACE_*`, tables `space`
   and `space_project` (migration `0006_spaces`, lossless both ways), audit actions `space.*`.
   Its rules do not change: a project is in at most one space, and a space only organises.
3. **English is the source language.** The glossary and the English catalog define the terms and
   the keys; Spanish is a translation typed against it, and stays selectable. English is the
   default and the fallback. A stored language preference is respected.
4. **Two error codes that differed by one letter are told apart**: `PROJECTS_ROOT_UNAVAILABLE`
   (the mounted directory, was `WORKSPACE_UNAVAILABLE`) and `PROJECT_FOLDER_UNAVAILABLE` (one
   project's directory, was `PROJECT_ROOT_UNAVAILABLE`).

## Consequences

- Breaking contract changes (routes, fields, error codes, the doctor check name `projects_root`).
  The web app, the generated clients and the Python client move together; no external consumers.
- A database at `0005_library` is migrated on the next start. Downgrading restores the old names.
- Old links to `/workspaces/…` no longer resolve.
- The sidebar preference stored as `sidebarWorkspaces` is read once more under its old name.

## Not done here

- **Deployment names**: `WORKSPACE_DIR`, `--workspace-dir`, `--include-workspace`,
  `workspace.tar.gz`, the container path `/workspace` and the default `.data/workspace`. They are
  stored in instance files, backups and volumes, so they need aliases and a migration of their own.
- **The product name** in titles and in the MCP server name (`latex-workspace`).
- **The other drifted terms** (bibliography, source control, settings, problems): the glossary
  will grow one term at a time, each with its rename.
- Unit tests of the web app still render in Spanish (`src/test/setup.ts`), which keeps the
  translation exercised; end-to-end tests already run in English.

## Alternatives considered

- **Keep "workspace" for the group** and rename only the other three meanings. Fewer changes, but
  the word still reads as "what I have open" and the group still needs explaining.
- **"Collection"** for the group. Clear, but it does not stretch if a space later carries defaults
  of its own; "folder" collides with directories on disk.
- **English only.** Removes the second catalog for good, at the cost of the app in the owner's
  language. **English by default only**, without making it the source, would have left the
  vocabulary defined in Spanish and drifting from the code.
