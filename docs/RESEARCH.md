# Research · product and technical design

Search, screening and evidence for a document, on top of the reference library. Decisions are in
[ADR-0009](adr/ADR-0009-reference-from-link.md) to [ADR-0018](adr/ADR-0018-research-findings.md); this
document says how the pieces fit and what is missing. Progress and backlog:
[RESEARCH_PLAN.md](RESEARCH_PLAN.md). User guide, in Spanish:
[CLAUDE_RESEARCH_GUIDE.md](CLAUDE_RESEARCH_GUIDE.md).

## 1. Audit (2026-12-27)

| Need | State before this work | Now |
|---|---|---|
| Library, search, BibTeX import/export, conflicts, `pliego.bib` | complete (ADR-0007, 0010) | reused |
| Reference from a link, DOI or arXiv id | complete (ADR-0009) | reused |
| Skills for Claude Code and Chrome | complete (ADR-0012) | use the new tools |
| Provider APIs for agents | complete, keys needed (ADR-0011) | unchanged |
| Inbox of proposals | partial: accept or dismiss one by one, only by provider id | extended |
| Sessions and queries | files of the research folder | in Pliego |
| Collections, tags, favourites, reading state, RIS and CSL-JSON | none | in Pliego ([ADR-0016](adr/ADR-0016-library-organisation.md)) |
| PDFs, notes, annotations | none (the viewer shows builds only) | temporary PDFs (ADR-0014) with a reader and notes ([ADR-0017](adr/ADR-0017-reader-annotations.md)) |
| Reviews, evidence, matrices, gaps | structured files of the research folder ([ADR-0015](adr/ADR-0015-research-automation.md)) | also in Pliego, decided by a person ([ADR-0018](adr/ADR-0018-research-findings.md)) |
| Citation checks in the editor | missing keys and duplicates in the panel | card on each citation; rules for missing, repeated and incomplete references |

Where the request and the repository differ:

- **"Workspace"** is a retired word ([glossary](GLOSSARY.md)). The three areas are Projects,
  Library and, inside the library, the inbox.
- **"No other MCP server"**: `pliego-research-mcp` already exists by an earlier decision of the
  owner. It stays; the new tools went into `latexws-mcp`.
- **Skills** are installed globally, as decided in ADR-0012.

## 2. Flow

```mermaid
flowchart LR
  C[Claude Code + Chrome] -->|sessions, queries, BibTeX| M[latexws-mcp]
  P[pliego-research-mcp] -->|proposals by id| A
  M --> A[API]
  A --> I[Inbox: reference_proposal]
  I -->|a person accepts| L[Library]
  L -->|used in the project| B[pliego.bib]
  B --> E[Editor and build]
```

The API opens no outbound connection and never drives the browser. The user signs in.

## 3. Data (migration `0008_research_sessions`)

| Table | Holds | Deleted with |
|---|---|---|
| `research_session` | objective, databases, criteria, notes, state, revision | its project |
| `research_query` | database, exact query, filters, total reported, records examined | its session |
| `reference_import` | one agent call: key, content hash, result per item | its project |
| `reference_proposal` (extended) | origin, classification, summary, verification, original entry, reason | never; its links become null |

States: session `draft`, `running`, `paused`, `completed`, `cancelled` (the last two take no
queries or imports until set back to `running`); proposal `pending`, `accepted`, `rejected`. Being a
duplicate is not a state: it is computed.

| Match | When | Effect |
|---|---|---|
| `same` | same DOI, or same key and title when one has no DOI | proposing it again is reported; accepting asks to keep or update |
| `similar` | only the title | shown for review; a batch skips it |

## 4. API

Under `/api/v1/projects/{projectId}/research`: `GET|POST /sessions`, `GET|PATCH /sessions/{id}`,
`POST /sessions/{id}/queries`, `GET /candidates`, `POST /imports`, `GET /imports/{id}`.
Human only, under `/library/proposals`: `PUT /{id}`, `POST /{id}/accept`, `POST /{id}/reject`,
`POST /decisions`. Limits: 25 items per import, 200 pending proposals, 200 per decision.

Findings (ADR-0018), under the same project prefix: `GET /findings`, `POST /findings/reviews`,
`/findings/evidence` and `/findings/gaps`, and `PUT /findings/{id}/decision` (human only).
`GET /api/v1/research/summary` counts findings, pending ones and sessions of each project that has
research, in one read, for the sidebar.
Annotations (ADR-0017), human only: `GET|POST /library/references/{id}/annotations` and
`PATCH|DELETE /library/annotations/{id}`.

## 5. MCP

| Flag of `latexws-mcp` | Tools |
|---|---|
| none | `get_reference`, `list_collections`, `list_research_sessions`, `get_research_session`, `list_research_candidates`, `get_import_proposal`, `list_research_findings` |
| `--allow-research` | `create_research_session`, `record_search_query`, `update_research_session`, `complete_research_session`, `propose_paper_review`, `propose_evidence`, `propose_research_gap` |
| `--allow-library-proposals` | `propose_reference_import` |

No tool accepts, rejects or deletes.

## 6. Interface

Library → Proposals is a side panel: state and session filters, what was searched, selection, and
for each article its source, the agent's reason, the BibTeX (editable) and the match with the
library. Collections, tags and the reading state are filters of the table and a section of the detail.

A project has its research at `/projects/{id}/research`, in four tabs: articles, matrix, gaps and searches.
`?view=` is `matrix`, `gaps`, `searches`, or `pending` and `partial`, which are lists of the articles tab; a
finding or a search opens beside the table (`?open=`). The matrix puts up to four articles side by side, a
line per dimension, with every evidence in full. It starts with the ones that share most dimensions. Any
cell can be sized, and the choice of articles and the sizes are remembered in the browser. CSV and
Markdown export every article, not only the chosen ones. An article opens in a panel over the table, which stays in use, also from the matrix
(`?open=` with its reference): main idea, problem, method, data, results, limitations and evidence, with
the page of the article after each note. The parts fold, and stay so in the next article. Each line of a section is a note; in the results, "measure: value. conditions (p. 3)" becomes a
row of a table, and what is written otherwise stays as text. Summary, in the header, uses the place of the detail: the objective of the main search,
progress and dimensions. `/research` has no page: it leads to the project used last, else to the one with most to
review. The PDF of a reference opens at `/library/{id}/read`, with its notes. In the editor, the
pointer over a citation shows the article, its notes and its evidence, and the bibliography panel
lists what the rules find. Those rules use no AI and fix nothing.

## 7. Security

- Web pages, PDFs, metadata and what an agent sends are untrusted data: BibTeX goes through the
  library's parser and limits, text is rendered as text, links must be https.
- Credentials, cookies and tokens are never read or stored; addresses that carry them are refused.
- Flags and `HUMAN_REQUIRED` rely on self-declared headers (ADR-0006). They stop a well-behaved
  agent, not one with a shell on this machine.

## 8. Tests

| Layer | Where |
|---|---|
| Rules, retries, conflicts, permissions | `apps/api/tests/test_api_research_sessions.py`, `test_api_reference_proposals.py` |
| Migration both ways | `apps/api/tests/test_api_migrations.py` |
| MCP tools and resuming from another process | `apps/mcp/tests/test_mcp_research.py`, `test_mcp_server.py` |
| Inbox | `apps/web/src/routes/library.test.tsx` |
| Annotations and findings | `apps/api/tests/test_api_reading.py`, `apps/mcp/tests/test_mcp_findings.py` |
| Organising the library | `tests/e2e/specs/14-library-organisation.spec.ts` |
| Reader, matrix, gaps, citation card, checks | `tests/e2e/specs/15-research-reading.spec.ts` |
| Proposal to compiled citation | `tests/e2e/specs/12-research-inbox.spec.ts` |
| Skills and installer | `integrations/claude-code/tests` |

None uses an academic platform, a browser session or a Claude subscription. The search with Claude
in Chrome is only checked by hand ([guide](CLAUDE_RESEARCH_GUIDE.md)).

## 9. Risks

| Risk | Answer |
|---|---|
| An agent invents a reference | source and "not checked" are visible; a person accepts |
| Publishers' terms forbid use with AI | the user authorises each database; exports by hand are supported |
| PDFs in M4: active content, disk use, backups | own directory outside projects, ids, hash, size limit; ADR before starting |
| The library grows past a few thousand | matching reads it whole on each call; index titles then |
