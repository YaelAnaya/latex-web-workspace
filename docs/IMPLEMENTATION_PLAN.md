# Implementation Plan · v0.2.0

**Status:** estimate, not calendar commitments. One full-time person; implement vertical slices, do not generate features without an acceptance test. PRD requirements FR-01–19. Prioritize macOS Apple Silicon and Linux AMD64; Windows smoke test with Docker Desktop/WSL2. Toolchain and SDK decisions are frozen after M0.

## 1. Milestones and dependencies

| ID | Milestone | Dependencies | Base effort (weeks) | Gate |
|---|---|---|---:|---|
| M0 | Spikes and ADRs | — | 1.5 | toolchain, auth (superseded by ADR-0006), mounts, LSP, SyncTeX, MCP demonstrated |
| M1 | Foundation monorepo/API/Docker | M0 | 1.5 | CI, OpenAPI, auth (superseded by ADR-0006) and worker health |
| M2 | Projects, editor, recovery | M1 | 2.5 | FR-01/02/12, conflicts without data loss |
| M3 | LSP, outline and diagnostics | M2 | 2 | FR-03/04/05/10 and LSP diagnostics |
| M4 | Worker and builds | M1/M2 | 2.5 | FR-06/09, cancellation and crash |
| M5 | PDF and SyncTeX | M4 | 2 | FR-07/08, multi-file fixture |
| M6 | Bibliography | M2/M3/M4 | 1 | FR-11, real compilation |
| M7 | Visual builders | M2/M4 | 1.5 | FR-13/15, undo and valid output |
| M8 | Local Git | M2 | 1.5 | FR-14, hooks/config and selective staging |
| M9 | CLI | M1–M8 depending on command | 1.5 | FR-17, package/exit codes |
| M10 | MCP | M9 client, M2/M4/M8 | 2 | FR-18, capability flags/approvals and agents |
| M11 | Hardening/release | all | 2.5 | FR-16/19 and NFR, multiplatform |

Total base **22 weeks**, indicative range 19–28 with uncertainty and rework; no parallelism assumed for one person. M4 can be developed before or alongside M3; start a basic CLI once M1 stabilizes so it can be used in tests from the start. MVP is not considered complete when M5 concludes.

## 2. Issue backlog

Each issue contains objective, minimal implementation and verifiable gate. Create milestone and labels `area:web/api/worker/cli/mcp/infra`, `type:spike/feature/test/security`, `priority:P0/P1`, FR references. External issues are not created automatically.

| Issue | Task and deliverable | Criteria / dependency |
|---|---|---|
| M0-01 | Spike Compose ARM64/AMD64, mount and ownership, TeX image | compile multi-file fixture without host TeX; worker network none |
| M0-02 | Spike CodeMirror grammar + TexLab RPC, completion/hover/definitions | Unicode fixture, labels/macros, cancellation; disable TexLab execution |
| M0-03 | Spike latexmk, timeout, subprocess group, BibTeX/Biber | error/success/cancel and no shell escape; .latexmkrc ignored |
| M0-04 | Spike PDF.js + SyncTeX, paths snapshot, crop/rotation | forward/inverse on fixture; PRD tolerance |
| M0-05 | Spike official MCP stdio, client in Codex/Claude Code | handshake and local tool call; pin SDK/client |
| M0-06 | Threat model and auth bootstrap/origin/leases (auth bootstrap superseded by ADR-0006: local no-auth model) | review traversal, CSRF (now cross-origin/rebinding, ADR-0006), dirty, Git config/hooks; ADRs updated |
| M1-01 | Create uv/pnpm workspace, packages, lint/typecheck/test | locked install from root; directional dependencies |
| M1-02 | FastAPI composition root, Pydantic, errors, health | /health, /doctor, pytest and request_id |
| M1-03 | SQLAlchemy/Alembic, base schema, backup | clean migration/upgrades, FKs/WAL, restart |
| M1-04 | Auth principal/token/code/cookie/CSRF/origin (superseded by ADR-0006; replaced by the access guard: Host/Origin/Sec-Fetch-Site/Content-Type) | negative auth, scopes and revoke tests (superseded: negative cross-origin, rebinding and media-type tests) |
| M1-05 | Web SPA shell, routing, QueryClient and design tokens | routes and error boundaries without SSR |
| M1-06 | OpenAPI export and api-client TS/Python | CI drift and contract test |
| M1-07 | Dockerfiles/proxy, Compose, volumes and spool heartbeat | local loopback, no socket, health |
| M2-01 | Register/create projects and root/metadata | mount escape rejected, portable folders |
| M2-02 | Lazy tree, CRUD/asset endpoints, atomic CAS | ETag 412, Unicode paths, traversal tests |
| M2-03 | CodeMirror buffers, tabs, save/undo/redo/search | preserve BOM/EOL, editor independent of API latency |
| M2-04 | Watcher/events WS, reconnect, conflict diff | external change dirty/clean, replay gap |
| M2-05 | Lease, drafts DB/IndexedDB, session restoration | browser/API crash, compare with disk, no overwrite |
| M3-01 | TexLab supervisor, LSP framing and lifecycle | crash/restart, idle stop, log limits |
| M3-02 | WS LSP allowlist + document lifecycle/versions | UTF-16/CRLF, old generation discarded |
| M3-03 | Completion and sanitized hover | context completions with fixtures, no active HTML |
| M3-04 | Definitions/references/history/outline | multi-file jump and buffer outline |
| M3-05 | LSP diagnostics, severity and navigation | versioned updates, error without visible line |
| M4-01 | Durable scheduler/queue/coalescing/trust | idempotent POST 202, persistent states |
| M4-02 | Snapshot manifest, ready marker, quota | hashes and traversal, concurrent external edit detection |
| M4-03 | Worker runner/timeout/process cleanup | cancel group, bounded logs, no network/secret |
| M4-04 | Result validation, copy artifacts, last-good | failure/corrupt keeps last valid, restart reconcile |
| M4-05 | Auto build debounce, manual save, logs/errors UI | autosave without concurrent builds, live status |
| M5-01 | PDF streaming/range and artifact retention | 206, ETag, no traversal, quota |
| M5-02 | PDF.js virtualization, zoom, rotate, search, export | 100-page fixture, candidate validation |
| M5-03 | Sync jobs and path mapping / manifest | exact source/PDF pair, stale blocked |
| M5-04 | Forward/inverse UI and coordinate transforms | zoom/rotation/cropbox tests and keyboard |
| M6-01 | Bib parser and search/index | preserve comments/unknown fields, duplicates |
| M6-02 | Create entry and insert cite | BibTeX/Biber compile and undo |
| M7-01 | Equation MathLive dialog/serializer | matrix, fraction, inline/display, version guard |
| M7-02 | Table model/grid/serializer | special chars, booktabs warning, valid compile |
| M7-03 | Builder accessibility and transactional insert | cancel does not mutate, undo once, focus restore |
| M8-01 | Git policy adapter and repo config threat tests | no hooks/external processes, trusted repo only |
| M8-02 | Status/diff/log + panel | correct staged/unstaged, binary/untracked |
| M8-03 | Init/stage/unstage/commit | selective, identity, detached/conflict handling |
| M9-01 | Python HTTP client and profile/auth/doctor (auth superseded by ADR-0006; client identity headers instead) | consistent errors, timeout/idempotent retry |
| M9-02 | CLI lifecycle/project/file commands | Compose host only, CAS, JSON exit codes |
| M9-03 | CLI build/log/pdf/diagnostics/git | real build fixture, --wait/--follow/cancel |
| M9-04 | CLI install/help/smoke + token management (token management superseded by ADR-0006) | uv tool packaging, no stdout logs in JSON |
| M10-01 | MCP stdio server read tools/resources | schema/discovery and read-only profile |
| M10-02 | Proposal DB/state machine/API/digest | TTL + replay and restart tests (scope superseded by ADR-0006: client-key ownership) |
| M10-03 | Approval UI/CLI + audit and agent apply | human approval, dirty/hash conflict, UI refresh |
| M10-04 | Build tools/diagnostics/read-only Git | no exec/trust/remote, real agent smoke |
| M11-01 | E2E, security abuse suite, accessibility | all FR matrix, no critical defects |
| M11-02 | Performance/quotas, platform matrix | PRD p95 targets measured, misses documented |
| M11-03 | Backup/restore/upgrade, images/packages, docs | clean install + restore drafts, license/SBOM scan (done: `latexws instance backup/restore`, README upgrade steps; license/SBOM out of scope for a personal project) |
| M11-04 | User evaluation/release candidate | 5–8 users, acceptance and release notes (done: CHANGELOG.md; user study out of scope for a personal project) |

## 3. Traceability

| Requirement | Implementation | Acceptance evidence |
|---|---|---|
| FR-01 | M2-01/02/04 | CRUD + external conflicts/security |
| FR-02 | M2-03 | editor/UTF-8/undo |
| FR-03 | M3-01/02/03 | contextual completion and stale response |
| FR-04 | M3-03 | hover sanitization |
| FR-05 | M3-04 | multi-file jump/ref |
| FR-06 | M4-01–05 | real build, queue/cancel |
| FR-07 | M5-01/02 | PDF zoom/search/valid preview |
| FR-08 | M5-03/04 | forward/inverse and stale |
| FR-09 | M3-05, M4-05 | LSP + build diagnostics/logs |
| FR-10 | M3-04 | live outline |
| FR-11 | M6-01/02 | bibliography and citation compile |
| FR-12 | M2-05 | crash/recovery |
| FR-13 | M7-01/03 | equation valid + undo |
| FR-14 | M8-01–03 | Local Git selective stage/commit |
| FR-15 | M7-02/03 | table compile + undo |
| FR-16 | M1-02/04/06, M2-04, M11-01 | API access guard/schema/reconnect |
| FR-17 | M9-01–04 | CLI fixture, package, exit codes |
| FR-18 | M10-01–04 | MCP clients, `--allow-*` capabilities (formerly scopes), proposal approval |
| FR-19 | M0-01, M1-07, M4-03, M11-03 | clean install, isolation, restart |

## 4. Tests and Definition of Done

- Unit: domain, path validation, revisions, serializers, build transitions, event schemas, access guard. Integration: temp filesystem + real SQLite, worker subprocess fixtures, LSP fake framing and real TexLab, temp git repo, approval. E2E Playwright with Compose, browser/editor/build/pdf/agent conflict. Fixtures without personal data, include, citations, errors, Unicode, a malicious test `.latexmkrc` and harmless Git hooks that must not run.
- CI per PR: lint Ruff/ESLint, typecheck, unit/integration, OpenAPI diff, SPA build, migrations. E2E and toolchain smoke in release CI and relevant changes, ARM64/AMD64 images, CVE/secret scanner and licenses. No mocks as the only toolchain test.
- Each issue: implemented per interfaces, tests and documentation, security review for external inputs, no secrets, no unregistered scope changes. If a spike fails, ADR with alternative; do not hide it behind a fallback that violates FR.
- Release: FR-01–19 complete, critical NFRs without exception (or block release), metrics measured, backups/restore, CLI/MCP package installable and client docs, images pinned and changelog.

## 5. Risks

| Risk | Mitigation / review trigger |
|---|---|
| Hostile TeX or execution config | trust gating + isolated worker; do not promise full sandbox; block untrusted |
| TexLab or Git config executable | validate in M0, allowlist, neutralize or move service; do not run if it fails |
| Bind mounts and cross-platform permissions | early spike, document file sharing and explicit mount, no broad chmod |
| External source edits in a race | CAS, app locks, watcher and recheck; state the limitation for external writers explicitly |
| SyncTeX paths and geometry | manifest and golden fixtures; no silent imprecise fallback |
| SQLite and inconsistent worker spool | durable state, atomic marker, reconcile, result integrity, idempotency |
| MCP client version drift / prompt injection | pin SDK, real smoke, content as data, `--allow-*` capability flags and review |
| Large TeX image / missing packages | documented profile, pinned image, measurement, no arbitrary installs |
| Browser storage eviction / crash | drafts backend + IndexedDB best effort, report limitations |

## 6. First sprint (M0)

Create planning branch and ADRs, minimal fixture with `main.tex`, include, bibliography, math, table, multi-page PDF and Unicode. Build throwaway prototypes of worker, LSP, SyncTeX, MCP and auth/mount. Record commands, versions, output, evidence, timings and limitations. At close, choose grammar, pin toolchain, MCP SDK, security configuration and Compose ownership; adjust estimates. Do not start complex features before validating these risks.
