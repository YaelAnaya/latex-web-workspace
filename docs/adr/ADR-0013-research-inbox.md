# ADR-0013 · Research sessions and the research inbox

**Status:** proposed · **Date:** 2026-12-27 · **Scope:** `apps/api` (migration 0008,
`/projects/{projectId}/research`, `/library/proposals`), `apps/mcp`, `apps/cli`, `apps/web`
(library, settings), `packages/contracts`, `packages/python-client`, `integrations/claude-code`, docs

**Amends:** [ADR-0011](ADR-0011-academic-research-mcp.md) decision 8 ("agents propose by id, never by
BibTeX"), which still holds for `pliego-research-mcp`, and [ADR-0012](ADR-0012-global-research-skills.md),
which left MCP tools for sessions for later.

## Context

What Claude finds in the browser, through the institution's databases, could only reach Pliego as a
file imported by hand: `propose_references` needs an id that a provider's API resolves, and that
needs keys. What had been searched, with which query and how many results, lived only in files of
the research folder. The owner asked for both in Pliego, through the existing `latexws-mcp` and
without a new server.

## Decision

1. **`latexws-mcp` proposes BibTeX.** `propose_reference_import` (`--allow-library-proposals`)
   sends entries taken from the platform's own export or record. An invented reference is
   possible this way, so the entry carries its source and whether the agent says it checked the
   metadata; the inbox shows "Metadata not checked" until it does.
2. **One inbox.** These proposals are rows of the existing `reference_proposal`, next to those of
   `pliego-research-mcp`, with their origin added. There is no second table of candidates and no
   second import path: parsing, limits, keys and duplicates are those of the library.
3. **Sessions are a log** (`--allow-research`): objective, authorised databases, criteria and each
   query exactly as it was run. What the platform reported, what was examined, the candidates, the
   duplicates and the accepted ones are separate numbers; the last three are counted, not declared.
4. **Work belongs to the project, not to the process.** An agent gets a new client id each time it
   starts, so sessions, candidates and idempotency keys are scoped to the bound project. In
   `/library/proposals` an agent still sees only its own.
5. **A retry adds nothing.** Creating a session, a query or an import takes an idempotency key: the
   same content returns the first result, other content is refused.
6. **A person decides, against the library of that moment.** `create` is refused if the article is
   registered; `link` keeps the library's reference; `replace` updates it and keeps its key, which
   the projects cite. `link` and `replace` name the reference that was reviewed and fail if the
   match has changed.
7. **A shared title is a hint, never a merge.** A preprint and its published version have different
   DOIs and are shown side by side. A batch leaves them pending.
8. **Corrections keep the original**, and dismissals keep their reason, which the agent can read.
9. **No session data in addresses.** URLs must be https; user names, passwords and parameters such
   as `token` or `sid` are refused.

## Consequences

- Unregistering a project deletes its sessions; the proposals and the references stay.
- The session of an institutional proxy cannot be told from its host name: the skills must send
  the article's public address.
- An agent sees every candidate of its project, also those another agent proposed.
- The inbox is polled every 30 seconds: the library has no event stream.
- Collections, tags, reviews and evidence have no tools yet: they come with their milestones.
- As in ADR-0006, the flags and the human-only rule are guard rails, not a boundary: an agent with
  a shell can call the local API.

## Alternatives considered

- **Only proposals by id.** Safer, and useless without provider keys, which is the usual case.
- **A `research_candidate` table** apart from the proposals. Two inboxes and two duplicate checks.
- **A status for conflicts.** It would be stale as soon as the library changed; the match is
  computed when it is read and again when it is accepted.
- **Storing the publisher's abstract.** Terms restrict it (ADR-0011); the agent sends its own summary.
