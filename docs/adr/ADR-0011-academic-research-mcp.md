# ADR-0011 · Academic research for agents

**Status:** accepted · **Date:** 2026-12-24 · **Scope:** `apps/research` (new), `apps/api` (migration
0007, `/library/proposals`, `/research`), `apps/web` (library, settings), `packages/contracts`, `packages/python-client`, docs

**Amended by:** [ADR-0013](ADR-0013-research-inbox.md): `latexws-mcp` can also propose BibTeX.

Extends [ADR-0009](ADR-0009-reference-from-link.md), which set aside "Scopus and IEEE APIs with the
user's key". [ADR-0003](ADR-0003-docker.md) (API and worker without outbound network) and the rule
of [ADR-0010](ADR-0010-library-first-references.md) (references are written to the library, by a
person) are unchanged.

## Context

The owner wants Claude to search the literature with specialised tools while Pliego queries,
validates, normalises and organises the results, all on the local machine. Decided by the owner: a
separate server, human approval always, only IEEE Xplore, Scopus and Springer for now, metadata
only, and access through the institution's login.

Read on 2026-12-24 in the providers' documentation:

| | IEEE Xplore | Scopus | Springer Nature |
|---|---|---|---|
| API | Metadata Search | Scopus Search | Meta v2 |
| Credential | API key | API key, and the institution's network or an institutional token | API key |
| Browser (SSO) session | not accepted | not accepted | not accepted |
| Use with AI | "Using Content as a source […] for any AI system" needs prior written consent | allowed only under conditions (§2.4): closed enterprise-grade environment, individual research, no training, no substantial local storage; MCP is named | **not read**: the site answered 503 |
| Published limits | shown at registration | 20,000 a week, 9 per second | not read |

So an institutional login cannot be what authenticates the tools. The institution counts in another
way: it gives the right to register the keys, and for Scopus the campus network.

## Decision

1. **`pliego-research-mcp`, a separate stdio server on the host**, is the only process that asks the
   providers. `latexws-mcp` stays bound to a project and without Internet access.
2. **Official APIs only.** No publisher page is read and no browser session or cookie is reused.
3. **Providers and keys are configured in the app**, in Settings → Research. Every provider is off
   until a person saves its key and states that its terms, or its written consent, allow this use.
   The server reads the settings from the local API before each use, so changes apply at once.
4. **Keys are write-only for the browser.** They live in `research.json` (0600) in the state
   directory, not in the database, so database backups do not carry them. `GET
   /research/providers` says only whether there is one; `GET /research/credentials` returns those
   of the enabled providers to local clients and refuses the web UI. They are never logged or
   returned by a tool; errors carry no URL, since two of the APIs take the key in it.
5. **Metadata only.** Abstracts are dropped as the answer is read, and nothing is written to disk:
   results stay in the memory of the process for an hour.
6. **One record per article.** Answers are normalised and merged by DOI, else by title, year and
   first author. The publisher's record wins over the index; disagreements are reported.
7. **`verify_citation` separates "no" from "don't know"**: `not_found` only when every provider
   asked answered, `unverifiable` when one failed.
8. **Agents propose by id, never by BibTeX.** `propose_references` (with `--allow-propose`) builds
   each entry from the provider's record, so an invented reference cannot be proposed through it.
9. **The tray.** `POST /library/proposals` is open to agents and changes only the tray. Accepting
   and rejecting are human-only (`HUMAN_REQUIRED`) and happen in Library → Proposals. Accepting
   creates the reference under the first free key, in one transaction. An article already in the
   library, already waiting, or rejected before is reported and not repeated.

## Consequences

- The searches and the caller's IP address reach the enabled providers, with the user's keys.
- What a tool returns enters the conversation with the model. The software cannot decide whether a
  contract allows that; it can only stay off until a person says so.
- Accepted references, and proposals with their BibTeX, are stored in Pliego's database.
- Scopus names every author only with a subscriber's access. Otherwise the record has the first
  one, marked `authorsComplete: false`, and its BibTeX says `and others`.
- Springer's year filter is a paid feature: a page of 25 is filtered locally, so a search by years
  can return fewer results than exist.
- **Not verified against live APIs**: there were no keys when this was written. The parsers follow
  the documentation (Springer's from prior knowledge) and treat every field as optional.
- As in ADR-0006, client identity is self-declared: the human-only rule is a guard rail, not a
  security boundary. Any process of the same user, including an agent with shell access, can read
  the keys from the API or from the file.
- This is the first secret Pliego stores: "no credentials are stored" (ADR-0006) still holds for
  access to Pliego itself, not for these keys.
- The tools need Pliego running. Restoring a backup does not bring the keys back.

## Alternatives considered

- **Automating the institutional login** to read the sites. Against their terms, fragile, and it
  would put the user's university credentials in the hands of an agent.
- **Flags in `latexws-mcp`.** One process less, but it would give Internet access to the server
  that reads the user's files.
- **Open sources** (Crossref, OpenAlex, arXiv…). They need no key and have no such restrictions; the
  owner prefers to leave them out for now. A provider is one class in `providers.py`.
- **Keys in the macOS keychain or the environment.** The first version did this; the owner wants
  them in the app, and the API runs in a container without access to the keychain.
- **A persistent cache.** Fewer requests, but Scopus's terms restrict local storage.
