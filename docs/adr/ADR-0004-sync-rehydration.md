# ADR-0004 · SyncTeX rehydration after the worker scratch is gone

**Status:** accepted · **Date:** 2026-12-10 · **Scope:** `latexws_contracts.spool` (`SyncRehydrate`), `latex_worker.jobs.run_sync`, `latex_api.infrastructure.spool.publish_sync`, `latex_api.application.builds_service.sync`

## Problem

TRD section 6 requires that a SyncTeX query for an older last-good PDF still works. The worker only
keeps the scratch (`<jobs>/<buildId>/{src,out}`) of its last N builds (`LATEXWS_RETENTION`, default 3),
so older builds answered `SYNC_UNAVAILABLE` although the API still holds that build's PDF,
`.synctex.gz` and manifest in its immutable cache.

## Decision

A sync request may carry a `rehydrate` block (optional, additive: `schemaVersion` stays 1):

```
<requests>/<syncJobId>/ready.json          { ..., "rehydrate": { rootTex, files[path,sha256,size], pdf{path,sha256,size}, synctex{...} } }
<requests>/<syncJobId>/rehydrate/<stem>.pdf
<requests>/<syncJobId>/rehydrate/<stem>.synctex.gz     (<stem> = stem of rootTex)
```

* **API, two attempts.** `BuildService.sync` first publishes a plain query. Only when the worker
  answers `SYNC_UNAVAILABLE` does it publish the same query again with `rehydrate` (files copied
  from the artifact cache, hashed while copying). Recent builds therefore never pay for copying up
  to 100 MiB per query; an old build costs one extra round trip and one copy per query.
* **Worker.** Scratch retained: used as before (the block is ignored). Scratch gone and a block
  present: `<jobs>/_rehydrate/<syncJobId>/out/` is created (private, `0700`), the two files are copied
  in with `O_NOFOLLOW`, size and sha256 checked against the block, the PDF header checked, and the
  tree is removed when the job ends (also swept by `cleanup_scratch` after a crash). Shape of the
  block is validated in `read_ready` like a build manifest (paths, limits, file names).
  Anything wrong (missing directory, hash mismatch, non-PDF) answers `SYNC_UNAVAILABLE`;
  that code is now only returned when rehydration is impossible.
* **Why sources are not recreated.** `synctex view|edit` never opens the `.tex` files: it matches
  the `Input:` records stored in the `.synctex.gz` (checked empirically with the sources deleted and
  the PDF/SyncTeX pair copied elsewhere; `view` also matches by trailing path components). So the
  minimal tree is just the PDF/SyncTeX pair plus the manifest from the request (paths and hashes for
  staleness, path mapping and `diskHash` of results).
* **Path mapping.** The recorded `Input:` paths are absolute scratch paths of the original run and
  would not match if `JOBS_DIR` changed. The worker reads the root file's recorded path from the
  `.synctex.gz` preamble (`synctex.recorded_src_root`, capped at 4 MiB decompressed) and strips
  `rootTex` from it to get the original source root. That root is used to build forward-query
  paths and as an extra root when mapping inverse results back to manifest paths. Records outside
  the manifest are still dropped.

## Consequences

* Same checks as before: `SYNC_STALE` on a `diskHash` mismatch, `INVALID_SYNC_REQUEST` for paths
  outside the manifest, no results for packages or the output directory.
* The worker trusts the request only after verifying hashes; the API is still the source of truth
  for what the manifest is. A worker older than this change rejects a request with `rehydrate`
  (`extra="forbid"`); API and worker are released together.
* `retention` keeps meaning "fast path": rehydration is a fallback, so a small `RETENTION` is safe.

## Tests

`apps/worker/tests/test_sync.py` (real toolchain): forward and inverse after the scratch is deleted
(same boxes as with scratch), a worker with a different `JOBS_DIR`, stale/outside-path checks
under rehydration, tampered file stays `SYNC_UNAVAILABLE`, block validation.
`apps/api/tests/test_api_builds_worker.py`: end to end through the API after evicting the scratch.
