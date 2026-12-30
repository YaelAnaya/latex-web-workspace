# ADR-0014 · Temporary PDFs of library references

**Status:** accepted · **Date:** 2026-12-27 · **Scope:** `apps/api` (migration 0009,
`/library/references/{id}/file`), `apps/web` (library), `packages/contracts`, Docker, docs

[ADR-0003](ADR-0003-docker.md) (API without outbound network) and
[ADR-0009](ADR-0009-reference-from-link.md) (publisher pages are not read by a program) are unchanged.

## Context

The owner wants the PDFs of the articles next to their references, with as little manual work as
possible, and asked for a temporary folder and temporary storage. The publishers' sites refuse
automated clients (ADR-0009), and licences usually forbid serial downloads.

## Decision

1. **The user downloads; Pliego files.** PDFs are dropped in the library. The browser reads the first
   page and the metadata with PDF.js and looks for a reference by DOI, by citation key in the file
   name, or by title. DOI and key preselect it, a title is only suggested, and an ambiguous clue is
   ignored. Nothing is saved until the user confirms.
2. **One temporary PDF per reference.** It is a reading copy, deleted 30 days after it was last opened
   (`LATEXWS_REFERENCE_FILE_TTL_DAYS`). The sweep runs at startup and once a day. The reference, its
   BibTeX and `pliego.bib` never depend on it.
3. **Bytes on disk, a row in the database.** `<reference_files_dir>/<referenceId>.pdf` and
   `reference_file`. The id does not change when the BibTeX or the key does; the PDF is served as
   `<citekey>.pdf`.
4. **Outside the state directory and not in the system's temporary folder**: `tmp/library-files` next
   to the state directory, or the `library_files` volume in Docker. The database backup does not carry
   the PDFs, and a restart does not lose them.
5. **Disk and database may disagree.** A row without its file is forgotten, and a `<uuid>.pdf` without
   a row is deleted by the sweep. Other files in the folder are not touched.
6. **Adding and removing are human-only.** `latexws-mcp` has no tool for the PDFs.

## Consequences

- An expired PDF has to be downloaded again. What must last belongs in a folder of the user's.
- `expires_at` is when the copy may be deleted. Until the next sweep it still opens, and opening it
  renews it; the date moves at most once a day.
- A scanned or encrypted PDF is matched only by its file name.
- As in ADR-0006, human-only is a guard rail: a local process can read the PDFs through the API.

## Alternatives considered

- **Downloading from the publishers.** Blocked, against their terms, and a risk to the institution's
  access.
- **BLOBs in SQLite.** One file to back up, but every backup would copy hundreds of megabytes.
- **Permanent storage.** Pliego would become the archive of the PDFs and need them in its backups.
- **Watching the Downloads folder.** The API runs in a container that does not see it.
