# ADR-0016 · Organising the library

**Status:** accepted · **Date:** 2026-12-28 · **Scope:** API, web, MCP, migration `0010_library_organisation`

Extends [ADR-0007](ADR-0007-projects-workspaces-library.md) and [ADR-0013](ADR-0013-research-inbox.md).

## Context

The library was one flat list. A research adds hundreds of references, and which ones matter, which
were read and what they are about had no place except the BibTeX itself.

## Decision

1. **Collections nest and a reference can be in several.** Deleting one keeps its references. A cycle
   is refused.
2. **Tags are one flat list with colour.** Names are compared without case, so "ML" and "ml" are one.
3. **Favourites and reading state belong to the reference**, not to a project.
4. **It lives in its own tables and never reaches BibTeX.** `pliego.bib` does not change when a
   reference is filed, and replacing an entry keeps its organisation.
5. **The view and the filters live in the URL.** A reload or a saved address shows the same rows.
6. **RIS and CSL-JSON become BibTeX in the browser** and go through the import preview that already
   existed. Types without an equivalent are marked before importing.
7. **An agent reads the collections and may suggest one** for what it proposes. The person files it.

## Consequences

- Exporting the library as BibTeX leaves its organisation out. The database backup has it.
- There is one import path, so conflicts and limits are the same for every format.

## Alternatives considered

- **BibTeX `keywords` and `groups`.** They would travel with the file, but every change would rewrite
  `pliego.bib`, and publishers fill `keywords` with their own words.
- **A parser for each format in the API.** Two more inputs to validate on the server for the same result.
