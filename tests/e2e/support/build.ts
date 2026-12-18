/** Build/PDF helpers shared by the build and SyncTeX specs. */
import { execFileSync } from 'node:child_process';
import type { Locator, Page } from '@playwright/test';
import { listBuilds } from './api';
import { editorTab, expect, saveActive, withEditorView } from './fixtures';

export const ACTIVE_BUILD_STATUSES = new Set(['preparing', 'running', 'validating', 'canceling']);

export function pdfPane(page: Page): Locator {
  return page.getByRole('region', { name: 'PDF' });
}

/** Build outcomes (and other notices) are toasts in this region; a new build replaces the previous outcome. */
export function toastRegion(page: Page): Locator {
  return page.getByRole('region', { name: 'Notifications' });
}

/** The "N / M" page counter of the PDF toolbar: current page input + total. */
export function pdfPageInput(page: Page): Locator {
  return pdfPane(page).getByRole('textbox', { name: 'Go to page' });
}

export function pdfCanvases(page: Page): Locator {
  return pdfPane(page).locator('canvas');
}

/** Toolbar Build button (text flips to "Building…" while a build runs). */
export function buildButton(page: Page): Locator {
  return page.getByRole('button', { name: /^(Build|Building…)$/ }).first();
}

/** Waits until the PDF pane has rendered a document with at least `minPages` pages and a painted canvas. */
export async function expectPdfRendered(page: Page, minPages = 1): Promise<number> {
  await expect(pdfCanvases(page).first()).toBeVisible({ timeout: 60_000 });
  const total = pdfPane(page).locator('label').filter({ has: page.getByRole('textbox', { name: 'Go to page' }) });
  await expect(total).toContainText(/\/\s*\d+/);
  const text = (await total.textContent()) ?? '';
  const pages = Number(/\/\s*(\d+)/.exec(text)?.[1] ?? 0);
  expect(pages).toBeGreaterThanOrEqual(minPages);
  return pages;
}

/** Inserts `text` at the start of 1-based `line` of the active editor and saves. */
export async function insertLineAndSave(page: Page, path: string, line: number, text: string): Promise<void> {
  await withEditorView(
    page,
    (view, a: { line: number; text: string }) => {
      const pos = view.state.doc.line(a.line).from;
      view.dispatch({ changes: { from: pos, insert: a.text }, selection: { anchor: pos + a.text.length } });
      view.focus();
    },
    { line, text },
  );
  await saveActive(page);
  await expect(editorTab(page, path)).not.toContainText('Unsaved changes');
}

/** PIDs + command lines of TeX processes (latexmk/pdflatex/...) whose command line or cwd mentions `root`. */
export function texProcessesUnder(root: string): string[] {
  const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const lines = out.split('\n').filter((l) => /latexmk|pdflatex|xelatex|lualatex|pdftex|bibtex|biber|synctex/.test(l) && !/\bps -axo\b/.test(l));
  const hits: string[] = [];
  for (const line of lines) {
    const pid = Number(/^\s*(\d+)/.exec(line)?.[1]);
    if (line.includes(root)) {
      hits.push(line.trim());
      continue;
    }
    // The command line may carry only relative paths: resolve the process cwd.
    try {
      const lsof = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (lsof.split('\n').some((l) => l.startsWith('n') && l.slice(1).startsWith(root))) hits.push(line.trim());
    } catch {
      /* process vanished or lsof unavailable */
    }
  }
  return hits;
}

/**
 * Samples the builds list in the background (a sampler, not a wait): records the maximum number of builds
 * in an executing state at once and the set of build ids seen. `stop()` returns the observations.
 */
export function sampleBuilds(projectId: string, intervalMs = 60) {
  let running = true;
  let maxActive = 0;
  const seen = new Set<string>();
  const loop = (async () => {
    while (running) {
      try {
        const builds = await listBuilds(projectId);
        const active = builds.filter((b) => ACTIVE_BUILD_STATUSES.has(b.status)).length;
        maxActive = Math.max(maxActive, active);
        for (const b of builds) seen.add(b.id);
      } catch {
        /* transient */
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      return { maxActive, seen };
    },
  };
}
