# ADR-0009 · References from a link

**Status:** accepted · **Date:** 2026-12-22 · **Scope:** `apps/web` (library import, editor reference panel), `infra/proxy` (CSP), docs

**Supersedes in part:** "No DOI or web lookup" in PRD FR-21 and the MVP exclusion "bibliography with
DOI/web services". [ADR-0003](ADR-0003-docker.md) (API and worker without outbound network) is
unchanged.

## Context

Adding a reference meant exporting BibTeX from the publisher's site and pasting it. The owner wants
to paste only the article's link, naming Scopus and IEEE Xplore as sources.

Measured on 2026-12-22 with a plain HTTP client:

| Source | Result |
|---|---|
| `api.crossref.org/works/{doi}/transform/application/x-bibtex` | BibTeX, `Access-Control-Allow-Origin: *` |
| `api.datacite.org/dois/application/x-bibtex/{doi}` (arXiv, Zenodo) | BibTeX, CORS allowed |
| Crossref `filter=alternative-id:{PII}` (ScienceDirect article id) | The DOI |
| IEEE Xplore article page | `202` with an empty body (bot wall); its REST endpoint `418` |
| Scopus record page | Redirect to the Elsevier sign-in |
| ScienceDirect article page | `403` |
| Crossref `alternative-id` for an IEEE article number | No result |

So publisher pages cannot be read by a program, from the server or otherwise, and an IEEE Xplore or
Scopus link does not contain the DOI. The DOI registries can be asked directly from a browser.

## Decision

1. **The browser asks the registries; the API does not.** `features/library/lib/link-resolver.ts`
   derives a DOI from the pasted text and requests BibTeX from Crossref, then DataCite (DataCite
   first for the prefixes it registers). The API and the worker keep no route to the Internet.
2. **A link is usable only when the DOI is in it.** Recognised: a bare DOI, `doi.org`, any URL with
   a DOI in its path or query, arXiv ids and URLs (`10.48550/arXiv.<id>`), `nature.com/articles/…`
   (`10.1038/<slug>`), and ScienceDirect article ids (through Crossref). Publisher pages are never
   fetched.
3. **Everything goes through the existing import review.** The looked-up BibTeX lands in the
   import box, where it can be edited, and then through preview (new / identical / conflict by
   citekey and DOI) and the all-or-nothing apply. The registries are not trusted to be clean, so
   the entry is tidied first: key `surname + year + first title word` (`he2016deep`), lowercase
   field names, a standard month macro, `--` in page ranges, HTML entities and inline tags
   removed, bare `&` and `%` escaped outside address fields.
4. **"Add to Pliego" bookmarklet for the sites that block reading** (IEEE Xplore, Scopus). It runs
   on the article page the user has open, reads the DOI (`citation_doi`, Dublin Core, PRISM, IEEE
   Xplore page data, else the first DOI in the page text) and opens `/library?add=<doi>`. That
   deep link only opens the import dialog on the link; nothing is written until the user confirms.
5. **CSP:** `connect-src` gains `https://api.crossref.org https://api.datacite.org`, nothing else.
6. **One record per article, and never a reused key.** The library is the one register of what
   the projects cite ([ADR-0007](ADR-0007-projects-workspaces-library.md) §3), so before a
   looked-up citation is offered it is placed against the library
   (`features/library/lib/placement.ts`, using the import preview of that one entry, which only
   reads):
   - the library has the same entry, or a reference with the same DOI: the article is **already
     registered**. The import names it and adds nothing to the box; the editor offers that
     reference;
   - the key belongs to a reference with another DOI or another title: a **different article**, so
     the citation takes the next free key (`he2016deep`, `he2016deepb`, `he2016deepc`…). Keys
     already in the import box count as taken;
   - the key belongs to a reference with **no DOI and the same title** (typically pasted from a
     search engine): it is the same article. In the import it goes to the review as a conflict,
     where "replace" completes that reference; the editor offers the existing reference.
7. **From the editor, a link registers in the library on its way to the project.** The "add from
   the library" search of the reference panel takes a link, a DOI or an arXiv id: the looked-up
   citation is shown as a row (the review), and "add" or "add and cite" creates the reference in
   the library, uses it in the project (so it reaches `pliego.bib`) and inserts the citation.
   Nothing is written to a project `.bib`. After an import in the library, the result step offers
   to use what was imported (new, identical and replaced references) in a project.

## Consequences

- The DOIs looked up, and the caller's IP address, reach Crossref and DataCite. Requests carry no
  cookies, no referrer and no custom headers (they stay CORS simple requests).
- Offline, the link field reports that the registry is unreachable; pasting BibTeX and every other
  feature work as before (NFR-06 holds).
- `/library?add=` can be opened by any page. It triggers at most a read of a public registry and
  shows the result in a dialog; the value is length-limited and parsed, never rendered as HTML.
- Registry metadata is as good as the publisher's deposit: missing fields and odd capitalisation
  happen, which is why the result is shown before it is imported.
- Placing a citation costs one or two local requests per link (the preview, and the reference it
  points at). If the library cannot be asked, the citation is offered as it came and the import
  preview decides, as before.
- Two articles with the same first author, year and first title word get keys that differ by a
  letter. The key is only a suggestion: it can be edited in the import box before importing.
- Not verified against live pages: the bookmarklet on IEEE Xplore and Scopus (both refuse automated
  clients); it is covered by unit tests against the documented page shapes.

## Alternatives considered

- **Fetch the article page from the API.** Needs outbound network in the API (against ADR-0003),
  opens a server-side request forgery surface, and does not work: the named sites block it.
- **Scopus and IEEE APIs with the user's key.** They work, but need per-user credentials stored by
  the app and, for Scopus, an institutional network.
- **A browser extension.** More reliable than a bookmarklet on strict pages, at the cost of a
  second artefact to build, sign and keep updated.
