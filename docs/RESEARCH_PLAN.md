# Research · plan and progress

Milestones of [RESEARCH.md](RESEARCH.md). They are numbered apart from those of
[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md). Update the status here at the end of each session.

| Milestone | Status |
|---|---|
| R0 Audit and design | done 2026-12-27 |
| R1 Research with skills and `import.bib` | done (ADR-0012); the search in Chrome needs the owner's check |
| R2 Inbox, sessions and MCP proposals | implemented and tested 2026-12-27; waits for the owner's review |
| R3 Library organisation | implemented and tested 2026-12-28 ([ADR-0016](adr/ADR-0016-library-organisation.md)); waits for the owner's review |
| R4 Academic PDFs | implemented and tested 2026-12-29 ([ADR-0017](adr/ADR-0017-reader-annotations.md)); R4-00 and R4-01 replaced by the temporary copies of ADR-0014 |
| R5 Research intelligence | implemented and tested 2026-12-29 ([ADR-0018](adr/ADR-0018-research-findings.md)); waits for the owner's review |
| R6 Citation intelligence | implemented and tested 2026-12-29; waits for the owner's review |

**Next step:** the manual test of the [guide](CLAUDE_RESEARCH_GUIDE.md). Not covered yet: saving a
highlight of the reader as evidence.

## Backlog

Local only: no issue has been published. Size: S under a day, M one to three days, L up to a week,
of a person's work. Every issue also requires: tests at each layer it touches, English and Spanish
copy, OpenAPI and clients regenerated, docs updated. Labels available today: `enhancement`,
`documentation`, `accessibility`.

| Issue | Goal and scope | Out of scope | Modules | Depends on | Accepted when | Risk | Priority, size |
|---|---|---|---|---|---|---|---|
| R2-01 | Correct the entry's fields in a form instead of BibTeX | new entry types | `ProposalRow` | R2 | a wrong year is fixed without touching BibTeX | macros lost: keep unknown fields | P2, S |
| R2-02 | See the sessions of a project from the editor | editing them | editor panels | R2 | a session with no candidates is visible | crowded panels | P2, S |
| R3-01 | Collections with subcollections; a reference in several | smart collections | migration, library service, sidebar | R2 | deleting one keeps its references; a cycle is refused | counts out of step | P1, L |
| R3-02 | Tags with colour, normalised names, batch assignment | tag hierarchies | migration, table, inspector | R3-01 | "ML" and "ml" are one tag | - | P1, M |
| R3-03 | Favourites and reading state | reading statistics | migration, inspector | - | both survive a restart and an import that replaces the entry | - | P1, S |
| R3-04 | Filters by tag, collection, project, state, type and year | FTS5 unless a measurement asks for it | library search, table | R3-01 to 03 | combined filters are kept in the URL | slow lists: measure at 5,000 | P1, M |
| R3-05 | RIS and CSL-JSON into the same import preview | exporting them | import dialog, parser | - | a file of each format gives the same preview as its BibTeX | lossy types: warn | P2, M |
| R3-06 | Suggested collection on a proposal; `list_collections` | creating them by MCP | proposals, MCP | R3-01 | accepting files it where the person chose | - | P2, S |
| R4-00 | ADR: where PDFs live, limits, backup and restore | - | docs | - | accepted by the owner | - | P1, S |
| R4-01 | Attach, open, download and detach a PDF; same file stored once | downloading from publishers | storage, Compose, backup | R4-00 | a restored backup opens the same file; a shared file is not deleted | path traversal, active content | P1, L |
| R4-02 | Reader with search, zoom and last page | build PDFs | PDF viewer | R4-01 | it reopens on the last page | coupling with SyncTeX | P1, M |
| R4-03 | Notes, highlights and page marks anchored to text | drawing | migration, reader | R4-02 | a changed PDF marks its annotations to reconcile | anchors that drift | P2, L |
| R5-01 | Paper reviews proposed by MCP and reviewed by a person | automatic grading | migration, MCP, inspector | R2 | abstract and full text are told apart | - | P1, L |
| R5-02 | Evidence: source text, interpretation and hypothesis kept apart | - | migration, MCP | R5-01 | each has page, origin and verification | quoting beyond what is allowed | P1, L |
| R5-03 | Comparison matrix and gaps, with export | PRISMA compliance claims | research views | R5-02 | each cell leads to its evidence | - | P2, L |
| R6-01 | Reference card in the editor: details, PDF, notes, evidence | - | editor | R4, R5 | works for `\cite`, natbib and biblatex commands | duplicates of TexLab's | P2, M |
| R6-02 | Checks: missing, duplicated and inconsistent references | automatic fixes | bibliography panel | - | rules and AI judgements are told apart | noise | P2, M |
