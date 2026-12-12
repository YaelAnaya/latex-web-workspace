/**
 * NFR-02: open a 1,000-file workspace p95 ≤ 2 s (excluding LSP initialisation); LSP ready
 * p95 ≤ 5 s after launch; completion/hover ≤ 500 ms p95 warm.
 *
 * Open = the explorer shows the root listing. Two measurements per fixture:
 *  - `reload`: full page load of /projects/:id (warm HTTP cache) → explorer rows painted
 *    (ms since navigation start: SPA boot + project + file list + render).
 *  - `navigate`: in-app click on the project in /projects → explorer rows painted.
 * Fixtures: `nested` (1,000 files in chapters/, figures/, data/; 6 root entries) and `flat`
 * (1,000 files in the root: the explorer renders 1,000 rows).
 *
 * LSP ready: a fresh project each sample (TexLab is launched per project): LSP WebSocket created
 * → first `status: ready`. Assistance: request → response round trip of `completion`/`hover` on
 * the WebSocket (the server-side latency the NFR is about), plus the UI latency (keystroke /
 * pointer → popup painted, which adds CodeMirror's fixed delays).
 */
import type { Page } from '@playwright/test';
import { fixtureProject } from '../../support/api';
import { expect, openFile, openWorkspace, placeCursor, setPreferences, test, treeItem, withEditorView } from '../../support/fixtures';
import { API_ORIGIN } from '../../support/stack';
import { writeFlatFiles, writeManyFiles } from '../fixtures';
import { installProbes, perfState, waitMark } from '../probes';
import { record, summarize } from '../report';
import { generatedProject, sleep, waitTexlabReady } from '../support';

const OPEN_SAMPLES = Number(process.env.PERF_OPEN_SAMPLES ?? 20);
const LSP_SAMPLES = Number(process.env.PERF_LSP_SAMPLES ?? 10);
const ASSIST_SAMPLES = Number(process.env.PERF_ASSIST_SAMPLES ?? 30);

/** In-page: run `action`, then resolve with the ms until `selector` matches ≥ `count` elements and a frame was produced. */
async function timeUntil(page: Page, action: () => Promise<void>, selector: string, count = 1, timeoutMs = 30_000): Promise<number> {
  await page.evaluate(
    ({ selector, count }) => {
      const w = window as unknown as { __until?: Promise<number>; __untilStart?: number };
      w.__until = new Promise<number>((resolve) => {
        const done = () => {
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => resolve(performance.now() - (w.__untilStart ?? 0));
            channel.port2.postMessage(0);
          });
        };
        const check = () => {
          if (w.__untilStart !== undefined && document.querySelectorAll(selector).length >= count) {
            observer.disconnect();
            done();
            return true;
          }
          return false;
        };
        const observer = new MutationObserver(check);
        observer.observe(document, { childList: true, subtree: true, attributes: true });
      });
      w.__untilStart = undefined;
    },
    { selector, count },
  );
  await page.evaluate(() => {
    (window as unknown as { __untilStart?: number }).__untilStart = performance.now();
  });
  await action();
  return page.evaluate(
    (timeout) =>
      Promise.race([
        (window as unknown as { __until: Promise<number> }).__until,
        new Promise<number>((_, reject) => setTimeout(() => reject(new Error('timeUntil timed out')), timeout)),
      ]),
    timeoutMs,
  );
}

async function measureOpen(page: Page, projectId: string, displayName: string, rootEntries: number) {
  const reload: number[] = [];
  const navigate: number[] = [];
  const context = page.context();
  for (let i = 0; i < OPEN_SAMPLES; i++) {
    const tab = await context.newPage();
    await setPreferences(tab);
    await installProbes(tab, { treeItems: rootEntries });
    await tab.goto(`/projects/${projectId}`);
    reload.push(await waitMark(tab, 'tree'));
    await tab.close();

    const nav = await context.newPage();
    await setPreferences(nav);
    await nav.goto('/projects');
    const link = nav.getByRole('link', { name: new RegExp(displayName) });
    await expect(link).toBeVisible();
    await sleep(200);
    navigate.push(await timeUntil(nav, () => link.click(), '[role="tree"] [role="treeitem"]', rootEntries));
    await nav.close();
  }
  return { reloadMs: summarize(reload), navigateMs: summarize(navigate), samples: { reload, navigate } };
}

async function apiListMs(projectId: string, samples = 20): Promise<ReturnType<typeof summarize>> {
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    const res = await fetch(`${API_ORIGIN}/api/v1/projects/${projectId}/files?parent=`);
    await res.arrayBuffer();
    times.push(performance.now() - t0);
  }
  return summarize(times);
}

test('NFR-02 open a 1,000-file workspace (nested and flat)', async ({ page, browser }) => {
  const nested = await generatedProject('perf-many', (dir) => writeManyFiles(dir, 1000));
  const flat = await generatedProject('perf-flat', (dir) => writeFlatFiles(dir, 1000));

  const nestedOpen = await measureOpen(page, nested.project.id, nested.name, 6);

  // Expanding figures/ (400 entries) in the nested tree.
  const expand: number[] = [];
  for (let i = 0; i < 10; i++) {
    const tab = await page.context().newPage();
    await setPreferences(tab);
    await openWorkspace(tab, nested.project.id);
    await expect(treeItem(tab, 'figures')).toBeVisible();
    expand.push(await timeUntil(tab, () => treeItem(tab, 'figures').click(), '[role="tree"] [role="treeitem"]', 6 + 400));
    await tab.close();
  }

  const flatOpen = await measureOpen(page, flat.project.id, flat.name, 1000);

  record(
    'NFR-02-open',
    {
      target: 'open 1,000-file workspace p95 ≤ 2,000 ms (excluding LSP init)',
      nested: { files: 1000, rootEntries: 6, ...nestedOpen, expandFigures400Ms: summarize(expand), apiRootListMs: await apiListMs(nested.project.id) },
      flat: { files: 1000, rootEntries: 1000, ...flatOpen, apiRootListMs: await apiListMs(flat.project.id) },
    },
    browser.version(),
  );
});

async function lspReady(page: Page, projectId: string) {
  await installProbes(page);
  await page.goto(`/projects/${projectId}`);
  await waitTexlabReady(page, 120_000);
  const state = await perfState(page);
  const socket = state.lsp.sockets[0]!;
  const ready = state.lsp.status.find((s) => s.state === 'ready')!;
  return { fromSocketMs: ready.t - socket, fromNavigationMs: ready.t };
}

test('NFR-02 TexLab ready after launch (thesis fixture and 1,000-file project)', async ({ browser }) => {
  const thesis = { socket: [] as number[], nav: [] as number[] };
  for (let i = 0; i < LSP_SAMPLES; i++) {
    const { project } = await fixtureProject('thesis', { trusted: true });
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setPreferences(page);
    const r = await lspReady(page, project.id);
    thesis.socket.push(r.fromSocketMs);
    thesis.nav.push(r.fromNavigationMs);
    await context.close();
  }
  const many = { socket: [] as number[], nav: [] as number[] };
  for (let i = 0; i < Math.max(3, Math.round(LSP_SAMPLES / 2)); i++) {
    const { project } = await generatedProject('perf-many-lsp', (dir) => writeManyFiles(dir, 1000));
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setPreferences(page);
    const r = await lspReady(page, project.id);
    many.socket.push(r.fromSocketMs);
    many.nav.push(r.fromNavigationMs);
    await context.close();
  }
  record(
    'NFR-02-lsp-ready',
    {
      target: 'LSP ready p95 ≤ 5,000 ms after launch',
      thesis: { fromSocketMs: summarize(thesis.socket), fromNavigationMs: summarize(thesis.nav) },
      files1000: { fromSocketMs: summarize(many.socket), fromNavigationMs: summarize(many.nav) },
    },
    browser.version(),
  );
});

test('NFR-02 completion and hover latency, warm (thesis fixture)', async ({ page, browser }) => {
  const { project } = await fixtureProject('thesis', { trusted: true });
  await installProbes(page);
  await openWorkspace(page, project.id);
  await openFile(page, 'main.tex');
  await waitTexlabReady(page);

  // Warm-up: one completion and one hover before sampling.
  const popup = page.locator('.cm-tooltip-autocomplete');
  const hover = page.locator('.cm-tooltip-hover');
  const completionUi: number[] = [];
  await placeCursor(page, '\\begin{document}', '\\begin{document}'.length);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  for (let i = -3; i < ASSIST_SAMPLES; i++) {
    await page.keyboard.type('\\sec');
    // Explicit trigger: measures the request, not CodeMirror's typing delay.
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    const ms = await timeUntil(page, () => page.keyboard.press('Control+Space'), '.cm-tooltip-autocomplete [role="option"]');
    if (i >= 0) completionUi.push(ms);
    await page.keyboard.press('Escape');
    for (let k = 0; k < 4; k++) await page.keyboard.press('Backspace');
    await sleep(150);
  }
  const typingUi: number[] = [];
  for (let i = 0; i < 10; i++) {
    await page.keyboard.type('\\se');
    const ms = await timeUntil(page, () => page.keyboard.type('c'), '.cm-tooltip-autocomplete [role="option"]');
    typingUi.push(ms);
    await page.keyboard.press('Escape');
    for (let k = 0; k < 4; k++) await page.keyboard.press('Backspace');
    await sleep(150);
  }

  const hoverUi: number[] = [];
  // Same target as the functional hover spec: \ref{sec:intro} (TexLab answers with the section title).
  const at = await withEditorView(page, (view) => {
    const index = (view.state.doc.toString() as string).indexOf('\\ref{sec:intro}') + 7;
    view.dispatch({ selection: { anchor: index }, scrollIntoView: true });
    return index;
  });
  await sleep(300);
  const point = await withEditorView(page, (view, index: number) => {
    const c = view.coordsAtPos(index);
    return { x: (c.left + c.right) / 2, y: (c.top + c.bottom) / 2 };
  }, at);
  for (let i = -3; i < ASSIST_SAMPLES; i++) {
    await page.mouse.move(point.x + 500, point.y + 250);
    await expect(hover).toBeHidden();
    await sleep(100);
    await page.mouse.move(point.x - 2, point.y);
    const ms = await timeUntil(page, () => page.mouse.move(point.x, point.y), '.cm-tooltip-hover');
    if (i >= 0) hoverUi.push(ms);
  }
  await page.mouse.move(point.x + 500, point.y + 250);

  const state = await perfState(page);
  const rtt = (method: string) => state.lsp.rtt.filter((r) => r.method === method).map((r) => r.ms);
  const completionRtt = rtt('complete');
  const hoverRtt = rtt('hover');
  expect(completionRtt.length).toBeGreaterThan(ASSIST_SAMPLES);
  expect(hoverRtt.length).toBeGreaterThan(ASSIST_SAMPLES / 2);
  record(
    'NFR-02-assist',
    {
      target: 'completion/hover p95 ≤ 500 ms warm',
      completionRttMs: summarize(completionRtt.slice(3)),
      hoverRttMs: summarize(hoverRtt.slice(3)),
      completionUiExplicitMs: summarize(completionUi),
      completionUiTypingMs: summarize(typingUi),
      hoverUiMs: summarize(hoverUi),
      notes: 'RTT = WebSocket request → response in the page. UI hover includes CodeMirror hoverTime (300 ms); typing completion includes activateOnTypingDelay (100 ms).',
    },
    browser.version(),
  );
});
