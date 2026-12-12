/**
 * NFR-04: drafts persisted with a ~1 s debounce; loss target ≤ 2 s.
 *
 * Each sample: a fresh copy of the thesis fixture, `main.tex` open, a new line typed one character
 * every 80 ms, then the renderer is crashed (CDP `Page.crash`: no pagehide, no unload, no flush)
 * `t` ms after the last keystroke. The server draft is then read back.
 *
 *  - `burst-t`: 20 characters (1.6 s of typing), crash at t ∈ {500, 1500, 2500} ms after the last one.
 *  - `continuous`: 75 characters (6 s of uninterrupted typing), crash right after the last one.
 *
 * `lossWindowMs` = crash time − time of the oldest keystroke missing from the server draft
 * (0 when nothing was lost): how much past typing a crash destroys. Target: ≤ 2,000 ms.
 */
import type { Page } from '@playwright/test';
import { fixtureProject } from '../../support/api';
import { expect, openFile, openWorkspace, setPreferences, test, withEditorView } from '../../support/fixtures';
import { API_ORIGIN } from '../../support/stack';
import { record, summarize } from '../report';
import { sleep } from '../support';

const REPS = Number(process.env.PERF_DRAFT_REPS ?? 5);
const KEY_INTERVAL = 80;

async function serverDraftText(projectId: string, file: string): Promise<string | null> {
  const res = await fetch(`${API_ORIGIN}/api/v1/projects/${projectId}/drafts?path=${encodeURIComponent(file)}`, { headers: { 'X-Latexws-Client': 'web' } });
  expect(res.status).toBe(200);
  const { items } = (await res.json()) as { items: Array<{ text?: string; updatedAt?: string }> };
  return items[0]?.text ?? null;
}

async function crashRenderer(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  const crashed = page.waitForEvent('crash', { timeout: 10_000 });
  const at = Date.now();
  void cdp.send('Page.crash').catch(() => undefined);
  await crashed;
  return at;
}

interface Sample {
  scenario: string;
  typed: number;
  persisted: number;
  lossWindowMs: number;
}

async function sample(browser: import('@playwright/test').Browser, scenario: string, chars: number, idleMs: number): Promise<Sample> {
  const { project } = await fixtureProject('thesis');
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await setPreferences(page);
  try {
    await openWorkspace(page, project.id);
    await openFile(page, 'main.tex');
    await expect.poll(() => withEditorView(page, (view) => view.state.readOnly as boolean)).toBe(false);
    // New empty line 2; wait until that edit is a server draft (the pipeline is live).
    await withEditorView(page, (view) => {
      view.dispatch({ selection: { anchor: view.state.doc.line(1).to } });
      view.focus();
    });
    await page.keyboard.press('Enter');
    await expect.poll(() => serverDraftText(project.id, 'main.tex'), { timeout: 15_000 }).not.toBeNull();
    await sleep(300);

    const text = 'abcdefghijklmnopqrstuvwxyz'.repeat(4).slice(0, chars);
    const times: number[] = [];
    for (const ch of text) {
      times.push(Date.now());
      await page.keyboard.type(ch);
      await sleep(KEY_INTERVAL);
    }
    await sleep(Math.max(0, idleMs - KEY_INTERVAL));
    const crashAt = await crashRenderer(page);
    await sleep(1500); // let a write that already reached the server finish

    const draft = (await serverDraftText(project.id, 'main.tex')) ?? '';
    const line2 = draft.split('\n')[1] ?? '';
    const persisted = text.startsWith(line2) ? line2.length : 0;
    const lossWindowMs = persisted >= text.length ? 0 : crashAt - times[persisted]!;
    return { scenario, typed: text.length, persisted, lossWindowMs };
  } finally {
    await context.close();
  }
}

test('NFR-04 draft loss window after an abrupt renderer crash', async ({ browser }) => {
  const samples: Sample[] = [];
  for (let rep = 0; rep < REPS; rep++) {
    for (const idle of [500, 1500, 2500]) samples.push(await sample(browser, `burst-${idle}`, 20, idle));
    samples.push(await sample(browser, 'continuous', 75, 0));
  }
  const by = (scenario: string) => samples.filter((s) => s.scenario === scenario);
  const scenarios = Object.fromEntries(
    ['burst-500', 'burst-1500', 'burst-2500', 'continuous'].map((name) => [
      name,
      {
        lossWindowMs: summarize(by(name).map((s) => s.lossWindowMs)),
        fullyPersisted: by(name).filter((s) => s.persisted === s.typed).length,
        runs: by(name).length,
        persistedChars: by(name).map((s) => `${s.persisted}/${s.typed}`),
      },
    ]),
  );
  record(
    'NFR-04',
    {
      target: 'loss window ≤ 2,000 ms (drafts debounced ~1 s)',
      method: 'thesis main.tex, 1 char / 80 ms, CDP Page.crash t ms after the last keystroke, server draft read back',
      scenarios,
      overallLossWindowMs: summarize(samples.map((s) => s.lossWindowMs)),
    },
    browser.version(),
  );
});
