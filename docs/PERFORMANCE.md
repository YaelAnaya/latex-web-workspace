# Performance · v0.2.0

Measurements of the PRD §4 non-functional targets (M11-02). The PRD calls these latencies *targets,
not observed results* and asks for documented hardware, so everything here comes from one machine
on one date. Treat the numbers as evidence for that host, not as a guarantee.

## 1. Summary

The p50/p95 values below come from the **reference run**: the host was otherwise quiet apart from
an unrelated container using about 5 cores. §4 also lists a second, **contended run**, made while a
3D game ran in the foreground. That run is reported because its numbers are much worse. The
bare-`<textarea>` control in §4.1 shows that the extra latency came from the host, not from the app.

| ID | Target | Measured (reference run) p50 / p95 | Verdict |
|---|---|---|---|
| NFR-01 | keystroke → visual update p95 ≤ 50 ms, 5,000-line `.tex`, LSP + auto build active | idle 19.8 / **35.5 ms**; busy (6 builds + PDF swaps while typing) 21.4 / **35.8 ms**; 0 long tasks | met (reference run predates §3.2; post-fix run under host contention ≈ bare-textarea control, §4.1) |
| NFR-02 | open 1,000-file workspace p95 ≤ 2 s (excl. LSP) | nested tree 113 / **143 ms** (page load), 143 / **167 ms** (in-app); flat 1,000 rows 306 / **435 ms** | met |
| NFR-02 | LSP ready p95 ≤ 5 s after launch | 74 / **112 ms** from socket (thesis); 91 / **108 ms** (1,000-file project) | met (see §5 note) |
| NFR-02 | completion / hover p95 ≤ 500 ms warm | request → response: completion 2.8 / **4.9 ms**, hover 1.7 / **2.5 ms** | met |
| NFR-03 | first page p95 ≤ 1.5 s, 100 pages / 20 MB, rest deferred | first PDF request → page 1 painted 84 / **100 ms**; 2 of 100 pages rendered | met on a quiet host; deferred *download* fixed (§3.1); p95 1.67 s under host contention (§4.3) |
| NFR-04 | drafts debounced ~1 s, loss ≤ 2 s | after the fix: max loss **956 ms** over 20 abrupt crashes (before: **6.3 s** while typing continuously) | met after fix (§3.2) |
| Builds | no SLA (record only) | thesis cold 5.1 s, warm 4.0 / 4.6 s; Mod+S → new PDF on screen 5.1 / 5.8 s | recorded |

NFR-05 to NFR-08 (security, offline, accessibility, portability) are not latency targets and are not
covered here. They are covered, as far as they are, by the API/worker test suites, the E2E suite
(`11-a11y`) and the Docker smoke test. Portability is still unverified: only macOS arm64 was tested.

## 2. Host and method

| | |
|---|---|
| Machine | Apple M5 Pro, 15 cores, 48 GiB RAM, internal SSD |
| OS | macOS 27.2.1 (26B131), arm64 |
| Browser | Chromium 159.0.8154.6 (Playwright 1.65.1, `channel: 'chromium'`, new headless mode, 1440×900) |
| Stack | host dev-style isolated stack (API + worker + `vite preview` of the production build), not Docker |
| Tools | Node 24.21.0, TexLab 5.26.0, latexmk 4.88 (TeX Live on the host) |
| Date | 2026-12-11; base commit `330b1fe` plus the changes described here |

Run with `pnpm --filter @latexws/e2e perf`. This uses
[`tests/e2e/playwright.perf.config.ts`](../tests/e2e/playwright.perf.config.ts), the specs in
[`tests/e2e/perf/specs`](../tests/e2e/perf/specs) and the fixture generators in
[`tests/e2e/perf/fixtures.ts`](../tests/e2e/perf/fixtures.ts). The perf specs are excluded from
`pnpm test`, `pnpm test:e2e` and CI. They reuse the E2E harness (`support/global-setup.ts`) on ports
8031/5203. Results are written to `tests/e2e/perf-results/results.json` (gitignored), together with
the host block and the 1-minute load average. Sample counts can be changed through environment
variables (see `tests/e2e/README.md`).

General conventions:

- **Percentiles** use the nearest rank (p95 of 20 samples is the 19th smallest).
- **"Painted"** is a timestamp taken in a task posted from the next `requestAnimationFrame` after the
  DOM condition holds, i.e. after that frame's style, layout and paint. This is slightly
  pessimistic: it includes the wait for the next frame, up to 16.7 ms at 60 Hz.
- **Warm** means the API, worker and TexLab are already running and the SPA bundle is in the HTTP
  cache, unless stated otherwise.
- **Fixtures** are generated and deterministic, never committed:
  - a compilable 5,000-line `main.tex` (sections, equations, lists, cross-references; 137 pages);
  - a nested 1,000-file project: 20 chapters × 20 `.tex`, 400 PNGs, 579 CSVs, `main.tex`,
    `refs.bib`, `README.md`;
  - a flat 1,000-file project: 1,000 `.tex` files in the root;
  - a 100-page document with one distinct 256×256 noise PNG per page. pdfLaTeX turns it into a
    **19.8 MB** PDF.

## 3. Fixes

### 3.1 PDF: the whole file was downloaded to show page 1 (NFR-03 "deferred")

*Cause.* `loadCandidatePdf` passed `disableAutoFetch: true` but left PDF.js's `disableStream` at its
default of `false`. Rendering was deferred: only the visible pages are mounted. But PDF.js kept
reading its initial full `GET` to the end in the background, so all 20 MB reached the browser
every time a PDF was opened or swapped.

*Fix.* `apps/web/src/features/viewer/lib/pdfjs.ts` now passes `disableStream: true`, with the
options factored out as `PDF_LOAD_OPTIONS`. The initial request is cancelled once the headers show
`Accept-Ranges`, and only the byte ranges the visible pages need are fetched. Regression test:
`apps/web/src/features/viewer/lib/pdfjs.test.ts`. The functional PDF/SyncTeX/search E2E specs
still pass.

| 100-page / 19.8 MB PDF | before | after |
|---|---|---|
| bytes received by the renderer (CDP `Network.dataReceived`) | 19,997,148 | **626,926** |
| requests (ranged) | 4 (3) | 9 (8) |
| first PDF request → page 1 painted, p50 / p95 | 75 / 85 ms (n=5) | 76 / 78 ms (n=3) |

On loopback the first-page time does not change. The difference shows on memory use, and over any
slower link (Docker proxy, remote host).

### 3.2 Drafts: continuous typing was never persisted (NFR-04)

*Cause.* `DraftPersister.schedule` was a pure trailing debounce: every edit restarted the 1 s
timer. While someone types without a 1 s pause, no draft is written at all. A crash after 6 s of
typing lost all 6 s. A 1.6 s burst followed by a crash 0.5 s later lost 2.1 s.

*Fix.* `apps/web/src/features/recovery/lib/draft-persister.ts` adds a maximum wait (`maxWaitMs`,
default 1,000 ms) measured from the first edit not yet written. The debounce stays at 1 s after the
last edit. Writes still carry the latest snapshot and stay serialised per path. During continuous
typing this means about one `PUT` per second. For a 5,000-line document that is about 200 KB/s on
loopback, which caused no long tasks in the NFR-01 busy run. Regression tests are in
`draft-persister.test.ts`: continuous typing writes at about 1/2/3 s, and the deadline restarts
after each write. The existing pure-debounce test now pins `maxWaitMs: 10_000`.

Method: thesis `main.tex`, one character every 80 ms, then the renderer is crashed with CDP
`Page.crash` *t* ms after the last keystroke (no `pagehide`, no flush), and the server draft is read
back. *Loss window* is the crash time minus the time of the oldest keystroke missing from the
draft (0 if none is missing).

| Scenario | before: loss p95 (n=2) | after: loss p50 / p95 / max (n=5) | after: fully persisted |
|---|---|---|---|
| 20 chars, crash 0.5 s after the last | 2,139 ms (nothing persisted) | 0 / 844 / 844 ms | 4/5 |
| 20 chars, crash 1.5 s after | 0 | 0 / 0 / 0 | 5/5 |
| 20 chars, crash 2.5 s after | 0 | 0 / 0 / 0 | 5/5 |
| 6 s of continuous typing, crash immediately | 6,373 ms (nothing persisted) | 179 / 956 / 956 ms | 1/5 |

The "after" column comes from the contended run (§4), so on a quiet host the loss is, if anything,
smaller. The IndexedDB fallback is not involved here: with the lease held, drafts go to the server.

## 4. Results per target

### 4.1 NFR-01: typing latency

Method: the 5,000-line `main.tex`, TexLab ready, the PDF on screen, the cursor on a new line after
line 2,500. 400 printable characters are typed through CDP, one every 45–85 ms. For each keydown,
`dom` is the first mutation of `.cm-content` after the event's `timeStamp`, and `frame` is the
painted mark that follows it. Event Timing entries (Chromium reports only those ≥ 16 ms),
`longtask` and `long-animation-frame` entries are collected during the same window.

- **idle**: auto build off.
- **busy**: auto build on, and Mod+S every 40 characters. Builds of the 137-page document (about
  5–7 s each), artifact ingestion, PDF swaps with PDF.js re-rendering the visible pages, LSP full-text
  changes and draft `PUT`s all run while typing.
- **control**: the same probe on a bare `<textarea>` in the same browser. It measures what the
  host adds (frame pacing, competition for the CPU/GPU).

| Run | Scenario | frame p50 / p95 / max | dom p95 | long tasks | LoAF (max blocking) |
|---|---|---|---|---|---|
| reference | idle | 19.8 / **35.5** / 39.3 ms | 1.5 ms | 0 | 0 |
| reference | busy (6 builds) | 21.4 / **35.8** / 43.4 ms | 1.9 ms | 0 | 0 |
| contended | idle | 59.7 / 119.9 / 207 ms | 3.0 ms | 0 | 247 (0 ms) |
| contended | busy (7 builds) | 56.7 / 163.3 / 258 ms | 5.4 ms | 0 | 275 (0 ms) |
| contended | control: bare `<textarea>` | 45.8 / **107.6** / 163 ms | | | |
| contended, after §3.2, same run | control: bare `<textarea>` | 53.6 / **108.0** / 202 ms | | | |
| contended, after §3.2, same run | idle | 49.3 / **114.9** / 230 ms | 2.2 ms | 0 | 285 (0 ms) |
| contended, after §3.2, same run | busy (7 builds) | 56.2 / **131.0** / 235 ms | 4.8 ms | 0 | 244 (0 ms) |

Reading: the editor applies a keystroke to the DOM in about 2 ms, even in the busy scenario, and
there were no long tasks. In the contended run many frames took up to about 120 ms, but none of
that was script blocking (LoAF `blockingDuration` 0). An empty `<textarea>` showed the same frame
delays, and so did a re-run with `--disable-gpu`. The contended numbers therefore measure the host,
not the app. The reference run was taken before the draft max-wait change (§3.2), and the host
stayed contended for the rest of the session, so no quiet run after that change exists. The last
three rows come from one run after the change, with the control in the same browser: idle typing on
the 5,000-line document is within 7 ms of an empty `<textarea>` at p95, and busy typing within
23 ms, with no long tasks. **Re-run `perf specs/nfr01` on a quiet host to refresh the reference
row.**

### 4.2 NFR-02: opening a large workspace, LSP

Open = the explorer shows the root listing (`[role=treeitem]` count reaches the expected value),
measured two ways. *Page load* is navigation start → rows painted, including SPA boot, the project
request and the file list. *In-app* is a click on the project in `/projects` → rows painted.
20 samples each, in a fresh tab of a warm browser context.

| Fixture | page load p50 / p95 | in-app p50 / p95 | API root listing p95 |
|---|---|---|---|
| nested (6 root entries) | 113 / 143 ms | 143 / 167 ms | 5.7 ms |
| flat (1,000 rows in the root) | 306 / 435 ms | 322 / 475 ms | 18 ms |
| expand `figures/` (400 children), nested | 153 / 183 ms | | |
| contended run: nested / flat (page load p95) | 481 / 714 ms | 427 / 699 ms | |

The explorer is not virtualised. 1,000 rows render in about 0.3–0.5 s, well inside the target, so
virtualisation or pagination was not needed. A folder with about 10,000 direct children would be
the point to revisit.

**LSP ready**: a fresh project per sample, so TexLab is launched each time. The figure is LSP
WebSocket creation → first `status: ready`. Thesis: 74 / 112 ms (n=10). 1,000-file project:
91 / 108 ms (n=5). From navigation start: about 0.2–0.4 s. Contended run: p95 129 / 124 ms.

**Assistance** (thesis, warm, n=30–40), measured as the request → response round trip on the LSP
WebSocket, seen from the page:

| | p50 / p95 | contended p95 |
|---|---|---|
| completion (`complete`) | 2.8 / 4.9 ms | 6.3 ms |
| hover | 1.7 / 2.5 ms | 5.3 ms |
| UI: Ctrl+Space → popup painted | 80 / 91 ms | 197 ms |
| UI: last typed char → popup painted | 131 / 134 ms (incl. 100 ms typing delay) | 261 ms |
| UI: pointer at rest → hover tooltip painted | 365 / 368 ms (incl. 300 ms `hoverTime`) | 582 ms |

The NFR is about the assistance latency, i.e. the round trip, and that is far below 500 ms. The
hover UI number is dominated by CodeMirror's fixed 300 ms hover delay, which is deliberate so that
tooltips don't flash while the pointer moves. Under contention the hover UI p95 (582 ms) exceeds
500 ms.

### 4.3 NFR-03: first page of a 100-page / 20 MB PDF

Method: the 100-page fixture is built once through the API (pdfLaTeX, 19,828,974 bytes). Each of
the 20 samples uses a fresh browser context (empty HTTP cache) and opens the workspace. The figure
is the first PDF request (Resource Timing) → page 1 painted, i.e. the text layer is filled after
`render()` resolved. Viewport 1440×900, default pane width, fit-width zoom.

| Run | request → page 1 p50 / p95 / max | navigation → page 1 p50 / p95 | pages mounted / painted | bytes |
|---|---|---|---|---|
| reference, before §3.1 | 84 / **100** / 102 ms | 240 / 279 ms | 2 / 2 | 20.0 MB |
| after §3.1, quiet (n=3) | 71 / 78 ms | 223 / 294 ms | 2 / 2 | 0.63 MB |
| after §3.1, contended (n=20) | 241 / 1,667 / 1,848 ms | 639 / 5,777 ms | 2 / 2 | 0.63 MB |

Deferred rendering holds: with 100 pages, only the 2 pages visible in the viewport (plus overscan)
are mounted and painted. In the contended run, 2 of the 20 samples took more than 1.5 s, which
pushes the p95 over the target. The median stayed at 241 ms. As in §4.1, the frames were slow but
no script blocked them. The quiet numbers are about 15× below the target.

### 4.4 Builds (no SLA)

API builds go through the real worker (latexmk, pdfLaTeX, SyncTeX). *Wall* is `POST /builds` →
terminal status as seen by the client. *Run* is the API's `startedAt` → `finishedAt`. Warm builds
are 10 rebuilds, each after a one-line source change. Measured in the contended run.

| Document | cold wall / run | warm run p50 / p95 |
|---|---|---|
| thesis fixture (BibTeX, 3 files) | 5.2 / 5.1 s | 4.0 / 4.6 s |
| 5,000-line document (137 pages) | 5.2 / 5.1 s | 7.3 / 41 s (one outlier; others 5.6–9 s) |
| 100-page / 20 MB PDF | 3.4 / 3.2 s | 2.6 / 2.6 s |

The 41 s warm build of the long document happened once, under the contended host; it was not
investigated further because builds have no SLA. The same latexmk run directly in a shell takes
1.9 s (long document) and 1.1 s (100-page document). The difference is the worker's isolation:
snapshot copy, a forced full latexmk run (`-norc`, no reuse of aux files across builds), SyncTeX,
result validation and ingestion.

**Save → PDF on screen** (thesis, auto build on, debounce 800 ms, n=10): Mod+S → page 1 of the
new PDF painted, 5.1 / 5.8 s (p50 / p95). Of that, the build run is 4.0 / 4.6 s and the debounce
0.8 s. The rest is ingestion and the PDF swap.

## 5. Notes and limits of this evidence

- **One host.** Only Chromium on macOS arm64 was measured. Firefox, WebKit, Linux/Windows, Docker
  (through the nginx proxy) and slower machines were not. The PRD's "16 GB RAM" reference
  hardware was not available; this host has 48 GiB.
- **Headless.** Chromium ran in the new headless mode, which uses the full browser rather than the
  headless shell. Frame timing on a visible window, especially on a 120 Hz display, will differ by
  up to a frame.
- **Host load.** The *contended* run shows how strongly other foreground workloads affect frame
  latency. Every NFR-01 run now records a bare-`<textarea>` control, so app regressions can be told
  apart from host noise.
- **"LSP ready"** is TexLab's initialised state as reported by the API. Indexing of a large
  workspace can continue after that. Completion right after "ready" in the 1,000-file project was
  not measured separately.
- **Completion and hover** were measured on the thesis fixture only, not on the 5,000-line document.
- **Two pre-existing flaky tests** fail under heavy host load, independently of these changes:
  - `apps/api/tests/test_api_builds.py::test_auto_build_debounce_and_coalescing` is
    timing-sensitive and also fails on unmodified `HEAD` on this host.
  - Two Vitest component tests time out at 5 s with the default worker count. They pass alone and
    with `--maxWorkers=4`.

## 6. Quotas and limits (TRD §5–6)

Enforcement was checked against the test suites. Four tests were added where coverage was missing.

| Limit | Enforced by | Test |
|---|---|---|
| source file 5 MiB | `documents_service`, route body limit | `test_api_files_documents.py::test_document_size_limits`, `::test_configured_size_limits_are_enforced` (new: the setting is honoured; 1 KiB boundary; route body limit `PAYLOAD_TOO_LARGE`) |
| asset 50 MiB | `files_service` (`ASSET_TOO_LARGE`), route body limit | `::test_asset_upload_limits`, `::test_configured_size_limits_are_enforced` (new) |
| snapshot 10,000 entries / 250 MiB (API side) | `spool_snapshot` (`SNAPSHOT_TOO_LARGE`) | `test_api_builds.py::test_snapshot_limits_and_missing_root`, `::test_snapshot_byte_limit` (new) |
| snapshot entries / bytes (worker side) | worker `manifest` (`LIMIT_EXCEEDED`) | `test_manifest.py::test_entry_limit`, `::test_total_size_limit`; rehydrate limits `test_sync.py::test_rehydrate_block_respects_the_configured_limits` (new) |
| build log 4 MiB (truncated, not failed) | worker `CappedLog` | `test_build.py::test_log_is_truncated_with_marker`, `test_process.py::test_capped_log_*` |
| PDF 100 MiB | worker `PDF_TOO_LARGE`, API result validation | `test_build.py::test_pdf_over_limit_fails_without_publishing`, `test_api_builds.py::test_tampered_results_are_rejected` |
| retention: last 3 + last good + pinned | `builds_scheduler.apply_retention` | `::test_retention_keeps_last_three_and_last_good`, `::test_retention_keeps_pinned_artifacts` (new) |
| global artifact quota 1 GiB | `builds_scheduler.enforce_quota` | `::test_artifact_quota_evicts_oldest_but_keeps_last_good`, `::test_artifact_quota_spares_pinned_artifacts` (new) |

No enforcement gap was found. Two observations were resolved afterwards. First, the API-side
snapshot limits are now settings (`LATEXWS_SNAPSHOT_MAX_BYTES`, `LATEXWS_SNAPSHOT_MAX_ENTRIES`,
defaults 250 MiB and 10,000 entries;
`test_api_builds.py::test_snapshot_limits_default_and_follow_settings`). Second, the API's read
cap on build logs was 8 MiB although the worker caps logs at 4 MiB; it is now
`LATEXWS_BUILD_LOG_MAX_BYTES` (default 4 MiB, the worker's `LATEXWS_MAX_LOG_BYTES`) plus the
worker's truncation marker, which the worker appends after the cap
(`::test_log_cap_matches_the_workers_and_allows_the_truncation_marker`). If you raise the
worker's cap, raise the API's to the same value.
