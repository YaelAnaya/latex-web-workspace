/**
 * Build timings (no SLA, PRD §4: "do not set a SLA for compilation duration"); recorded only.
 *
 *  - API builds of the thesis fixture: the first build of a fresh copy ("cold": empty output dir,
 *    no aux files) and 10 rebuilds after a one-line edit ("warm").
 *  - Same for the generated 5,000-line document and the 100-page / 20 MB PDF document.
 *  - UI: save (Mod+S) with auto build on → build → new PDF painted in the viewer (page 1 text
 *    layer replaced), thesis fixture, 10 samples. Includes the project's auto-build debounce.
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, fixtureProject, listBuilds } from '../../support/api';
import { editorTab, expect, openFile, openWorkspace, test, withEditorView } from '../../support/fixtures';
import { writeBigPdfProject, writeLongTex } from '../fixtures';
import { installProbes, waitMark } from '../probes';
import { record, summarize } from '../report';
import { generatedProject, sleep, timedBuild } from '../support';

const WARM = Number(process.env.PERF_WARM_BUILDS ?? 10);

async function coldWarm(projectId: string, dir: string, file = 'main.tex') {
  const cold = await timedBuild(projectId);
  const warmWall: number[] = [];
  const warmRun: number[] = [];
  for (let i = 0; i < WARM; i++) {
    // A real source change each time (latexmk would otherwise have nothing to do).
    fs.appendFileSync(path.join(dir, file), `% rebuild ${i}\n`);
    await sleep(300); // let the watcher see the change before the snapshot
    const warm = await timedBuild(projectId);
    warmWall.push(warm.wallMs);
    if (warm.runMs !== null) warmRun.push(warm.runMs);
  }
  return {
    coldWallMs: cold.wallMs,
    coldRunMs: cold.runMs,
    warmWallMs: summarize(warmWall),
    warmRunMs: summarize(warmRun),
  };
}

test('build times: thesis, 5,000-line document, 100-page / 20 MB PDF', async ({ browser }) => {
  const thesis = await fixtureProject('thesis', { trusted: true });
  const long = await generatedProject('perf-long-build', (dir) => writeLongTex(dir, 5000));
  const big = await generatedProject('perf-big-build', (dir) => writeBigPdfProject(dir));
  record(
    'builds-api',
    {
      note: 'wall = POST /builds → terminal status (client); run = startedAt → finishedAt (API record)',
      thesis: await coldWarm(thesis.project.id, thesis.dir),
      long5000: await coldWarm(long.project.id, long.dir),
      pdf100pages20MB: await coldWarm(big.project.id, big.dir),
    },
    browser.version(),
  );
});

test('save → auto build → PDF swap in the viewer (thesis)', async ({ page, browser }) => {
  const { project } = await fixtureProject('thesis', { trusted: true });
  await timedBuild(project.id);
  await api('PATCH', `/projects/${project.id}/settings`, { autoBuild: true });
  const settings = await api<{ settings: { debounceMs: number } }>('GET', `/projects/${project.id}`);

  await installProbes(page, { pdf: true });
  await openWorkspace(page, project.id);
  await openFile(page, 'main.tex');
  await waitMark(page, 'pdf1');

  const swap: number[] = [];
  const buildRun: number[] = [];
  for (let i = 0; i < WARM; i++) {
    const before = new Set((await listBuilds(project.id)).map((b) => b.id));
    await withEditorView(
      page,
      (view, n: number) => {
        const pos = view.state.doc.line(1).to;
        view.dispatch({ changes: { from: pos, insert: `\n% swap ${n}` }, selection: { anchor: pos } });
        view.focus();
      },
      i,
    );
    // Tag the current page-1 text layer: the swap replaces its children.
    await page.evaluate(() => document.querySelectorAll('[data-page-number="1"] .pdf-text-layer > *').forEach((e) => e.setAttribute('data-perf-old', '')));
    const t0 = await page.evaluate(() => performance.now());
    await page.keyboard.press('ControlOrMeta+s');
    await expect(editorTab(page, 'main.tex')).not.toContainText('Unsaved changes');
    const handle = await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-page-number="1"] .pdf-text-layer > *');
        return el && !el.hasAttribute('data-perf-old') ? performance.now() : null;
      },
      undefined,
      { polling: 'raf', timeout: 120_000 },
    );
    swap.push(((await handle.jsonValue()) as number) - t0);
    const fresh = (await listBuilds(project.id)).filter((b) => !before.has(b.id) && b.status === 'succeeded');
    for (const b of fresh) {
      const started = Date.parse(String(b.startedAt));
      const finished = Date.parse(String(b.finishedAt));
      if (Number.isFinite(started) && Number.isFinite(finished)) buildRun.push(finished - started);
    }
    await sleep(500);
  }
  record(
    'save-to-pdf-swap',
    {
      note: 'Mod+S → page 1 of the new PDF painted (rAF resolution); includes the auto-build debounce',
      autoBuildDebounceMs: settings.settings.debounceMs,
      saveToSwapMs: summarize(swap),
      buildRunMs: summarize(buildRun),
    },
    browser.version(),
  );
});
