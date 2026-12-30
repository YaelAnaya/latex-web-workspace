# ADR-0017 · Reader and annotations

**Status:** accepted · **Date:** 2026-12-28 · **Scope:** API, web, migration `0011_research_reading`

[ADR-0014](ADR-0014-temporary-reference-pdfs.md) stands: PDFs are temporary copies. This replaces the
permanent attachments that the plan had as R4-00 and R4-01.

## Context

Notes and highlights need a PDF, but Pliego deletes its copy after 30 days without use, and the next
copy may be another version of the article.

## Decision

1. **An annotation belongs to the reference, not to the file.** It stays when the PDF expires, is
   removed or is replaced.
2. **The anchor is text**: page, quote and what surrounds it, compared without white space. No
   coordinates are stored. A page mark has no quote.
3. **An anchor that is not found is shown, never moved in silence.** The note says that this PDF does
   not have the text on that page and offers to look in the others.
4. **The last page read stays in this browser**, in `localStorage`. It is not worth a table.
5. **The reader is the build viewer** without SyncTeX, at `/library/{referenceId}/read`.

## Consequences

- A scanned PDF without text only admits page marks.
- Text repeated on a page is told apart by what surrounds it.
- Annotations are written by people. No MCP tool reads or writes them.

## Alternatives considered

- **Rectangles.** Exact on one file and wrong on any other.
- **Writing them into the PDF.** They would expire with it, and the publisher's file would change.
