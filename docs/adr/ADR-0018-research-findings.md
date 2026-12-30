# ADR-0018 · Reviews, evidence and gaps in Pliego

**Status:** accepted · **Date:** 2026-12-28 · **Scope:** API, web, MCP, migration `0011_research_reading`

Changes point 1 of [ADR-0015](ADR-0015-research-automation.md), which kept them only in files, and the
first of its consequences. The files of the research stay: they work with Pliego closed and hold the
checkpoints. Pliego holds what a person reviews.

## Context

The owner asked for the remaining milestones. Evidence that nobody can see beside the article is hard
to check, and the agent cannot be the one who checks it.

## Decision

1. **One table of findings**: `review`, `source`, `interpretation`, `hypothesis` and `gap`. The last
   four are never mixed: the interface and the exports name what the source does not say.
2. **Agents propose, a person decides.** Every finding starts as pending. The decision is human only
   and can be undone. No MCP tool decides or deletes.
3. **`source` needs a quote and where it is.** Without them the API refuses it.
4. **A review says what was read**: abstract, a part or the full text.
5. **A gap is accepted only** with the search that tried to refute it and evidence already accepted.
6. **The same content is the same finding.** Proposing it again returns it with its decision, so a
   retry or a new session does not reopen what was dismissed.
7. **The matrix is derived**: references by dimension, without what was dismissed. It is exported to
   CSV and Markdown, with what nobody has checked marked in each cell.

## Consequences

- Findings can be in the files and in Pliego. The decision that counts is the one in Pliego.
- Dimensions are free text: "latency" and "inference time" are two columns.
- As in ADR-0006, the client declares who it is: a guard rail, not a security boundary.
- A finding cannot be edited. The agent proposes a corrected one and the person dismisses the other.

## Alternatives considered

- **A table for each kind.** Three copies of the same states, permissions and routes.
- **Importing the files of the research.** Two sources of truth, and paths outside the workspace.
