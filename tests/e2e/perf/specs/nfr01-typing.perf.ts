/**
 * NFR-01: keystroke → visual update p95 ≤ 50 ms on a 5,000-line document, the UI not blocked by
 * background processes (TexLab and auto build active).
 *
 * Two runs on the same 5,000-line `main.tex`, cursor in the middle (line 2,500), one character
 * every 45–85 ms (a fast typist):
 *  - `idle`: TexLab ready, a PDF shown, auto build off.
 *  - `busy`: auto build on and Mod+S every 40 characters, so builds of the 137-page document,
 *    artifact ingestion and PDF swaps (PDF.js re-rendering the visible pages) run while typing.
 */
import { listBuilds } from '../../support/api';
import { editorText, expect, openFile, openWorkspace, test, withEditorView } from '../../support/fixtures';
import { api } from '../../support/api';
import { writeLongTex } from '../fixtures';
import { installProbes, perfState, startKeyProbe } from '../probes';
import { record, summarize } from '../report';
import { generatedProject, sleep, timedBuild, typingText, waitTexlabReady } from '../support';
import type { Browser, Page } from '@playwright/test';

const KEYS = Number(process.env.PERF_KEYS ?? 400);
const SAVE_EVERY = 40;

async function typeMeasured(page: Page, count: number, saveEvery: number | null) {
  const text = typingText(count);
  await startKeyProbe(page);
  const start = await page.evaluate(() => performance.now());
  let seed = 11;
  for (let i = 0; i < text.length; i++) {
    await page.keyboard.type(text[i]!);
    if (saveEvery && i > 0 && i % saveEvery === 0) await page.keyboard.press('ControlOrMeta+s');
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    await sleep(45 + (seed % 41));
  }
  await sleep(500);
  const end = await page.evaluate(() => performance.now());
  const state = await perfState(page);
  const inWindow = <T extends { start: number }>(list: T[]) => list.filter((e) => e.start >= start && e.start <= end);
  const longTasks = inWindow(state.longTasks);
  const loaf = inWindow(state.loaf);
  const keydownEvents = state.keys.events.filter((e) => e.name === 'keydown');
  return {
    keystrokes: text.length,
    sampled: state.keys.samples.length,
    windowMs: Math.round(end - start),
    frameMs: summarize(state.keys.samples.map((s) => s.frame)),
    domMs: summarize(state.keys.samples.map((s) => s.dom)),
    over50ms: state.keys.samples.filter((s) => s.frame > 50).length,
    eventTiming: {
      note: 'Chromium reports only events ≥ 16 ms; missing keystrokes were < 16 ms',
      keydownEntries: keydownEvents.length,
      keydownDurationMs: summarize(keydownEvents.map((e) => e.duration)),
      keydownProcessingMs: summarize(keydownEvents.map((e) => e.processing)),
    },
    longTasks: { count: longTasks.length, totalMs: Math.round(longTasks.reduce((s, t) => s + t.duration, 0)), maxMs: Math.round(Math.max(0, ...longTasks.map((t) => t.duration))) },
    longAnimationFrames: {
      count: loaf.length,
      maxMs: Math.round(Math.max(0, ...loaf.map((t) => t.duration))),
      maxBlockingMs: Math.round(Math.max(0, ...loaf.map((t) => t.blocking))),
    },
    samples: state.keys.samples.map((s) => Math.round(s.frame * 10) / 10),
  };
}

/**
 * Control: the same keystroke → frame probe on a bare <textarea> in the same browser. It shows what
 * the host itself adds (frame pacing, other workloads competing for CPU/GPU); compare the app's
 * numbers with it before blaming the app.
 */
async function controlTextarea(browser: Browser, count: number) {
  const page = await browser.newPage();
  try {
    await page.setContent('<textarea id="t" style="width:800px;height:400px"></textarea>');
    await page.focus('#t');
    await page.evaluate(() => {
      const w = window as unknown as { __control: number[] };
      w.__control = [];
      let t0 = 0;
      document.addEventListener('keydown', (e) => (t0 = e.timeStamp), true);
      document.getElementById('t')!.addEventListener('input', () => {
        const start = t0;
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => w.__control.push(performance.now() - start);
          channel.port2.postMessage(0);
        });
      });
    });
    let seed = 11;
    for (let i = 0; i < count; i++) {
      await page.keyboard.type('a');
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      await sleep(45 + (seed % 41));
    }
    await sleep(300);
    return summarize(await page.evaluate(() => (window as unknown as { __control: number[] }).__control));
  } finally {
    await page.close();
  }
}

test('NFR-01 keystroke latency on a 5,000-line document (idle and busy)', async ({ page, browser }) => {
  const control = await controlTextarea(browser, 200);
  const { project } = await generatedProject('perf-long', (dir) => writeLongTex(dir, 5000));
  await timedBuild(project.id); // a PDF is on screen from the start

  await installProbes(page, { pdf: true });
  await openWorkspace(page, project.id);
  await openFile(page, 'main.tex');
  expect((await editorText(page)).split('\n').length).toBeGreaterThanOrEqual(5000);
  await waitTexlabReady(page);

  // Cursor at the end of line 2,500, on a fresh line.
  await withEditorView(page, (view) => {
    const line = view.state.doc.line(2500);
    view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
    view.focus();
  });
  await page.keyboard.press('Enter');
  await sleep(1000);

  const idle = await typeMeasured(page, KEYS, null);

  await api('PATCH', `/projects/${project.id}/settings`, { autoBuild: true });
  await page.keyboard.press('ControlOrMeta+s');
  const before = new Set((await listBuilds(project.id)).map((b) => b.id));
  await sleep(1500);
  const busy = await typeMeasured(page, KEYS, SAVE_EVERY);
  await sleep(4000);
  const during = (await listBuilds(project.id)).filter((b) => !before.has(b.id));

  record(
    'NFR-01',
    {
      target: 'p95 keystroke → next frame ≤ 50 ms',
      document: '5,000 lines (main.tex), cursor at line 2,500',
      controlBareTextareaFrameMs: control,
      idle,
      busy: { ...busy, buildsDuringTyping: during.length, succeeded: during.filter((b) => b.status === 'succeeded').length },
    },
    browser.version(),
  );
});
