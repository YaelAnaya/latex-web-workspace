/**
 * Build + PDF (PRD FR-06 build, FR-07 PDF viewer, FR-09 diagnostics).
 *
 * Evidence for:
 *  - FR-06 "Build is explicit, requires trust; auto build is debounced and coalesced; one build at a time;
 *    cancel ends the whole process tree."
 *  - FR-07 "The viewer renders the compiled PDF, keeps the last valid PDF when a build fails, and offers
 *    search, zoom and download."
 *  - FR-09 "Build errors appear in Problems with file:line; activating one opens the file at that line;
 *    a new build replaces the previous build diagnostics."
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, fixtureProject, getDocument, listBuilds, startBuild, waitForBuild, type Build } from '../support/api';
import {
  buildButton,
  expectPdfRendered,
  insertLineAndSave,
  pdfCanvases,
  pdfPageInput,
  pdfPane,
  sampleBuilds,
  texProcessesUnder,
  toastRegion,
} from '../support/build';
import { editorCursor, editorTab, editorText, expect, mod, openFile, openWorkspace, buildStatus, test } from '../support/fixtures';

/** Trusted thesis with one successful build already done through the API, workspace open with the PDF shown. */
async function openBuiltThesis(page: import('@playwright/test').Page, settings: Record<string, unknown> = {}) {
  const fx = await fixtureProject('thesis', { trusted: true, settings });
  const first = await waitForBuild(fx.project.id, (await startBuild(fx.project.id)).id, 110_000);
  expect(first.status, JSON.stringify(first)).toBe('succeeded');
  await openWorkspace(page, fx.project.id);
  await expectPdfRendered(page, 2);
  return { ...fx, first };
}

test.describe('build and PDF', () => {
  test('untrusted project: Build asks for trust, then builds and renders a multi-page PDF', async ({ page }) => {
    const { project } = await fixtureProject('thesis');
    expect(project.trusted).toBe(false);
    await openWorkspace(page, project.id);

    await buildButton(page).click();
    const dialog = page.getByRole('alertdialog', { name: 'Trust this project?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Trust and build' }).click();
    await expect(dialog).toBeHidden();

    await expect.poll(async () => (await listBuilds(project.id))[0]?.status, { timeout: 110_000 }).toBe('succeeded');
    const pages = await expectPdfRendered(page, 2);
    expect(pages).toBeGreaterThanOrEqual(2);
    await expect(buildStatus(page)).toContainText('Built');
    expect((await api<{ trusted: boolean }>('GET', `/projects/${project.id}`)).trusted).toBe(true);
  });

  test('auto build is coalesced: quick saves never overlap builds and produce fewer builds than saves', async ({ page }) => {
    const { project } = await openBuiltThesis(page, { debounceMs: 300 });
    const baseline = (await listBuilds(project.id)).length;

    // Enable auto build with the toolbar toggle button.
    const auto = page.getByRole('button', { name: 'Auto build' });
    await auto.click();
    await expect(auto).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await api<{ settings: { autoBuild: boolean } }>('GET', `/projects/${project.id}`)).settings.autoBuild).toBe(true);

    await openFile(page, 'chapters/intro.tex');
    const sampler = sampleBuilds(project.id);
    const saves = 6;
    for (let i = 1; i <= saves; i++) {
      await insertLineAndSave(page, 'chapters/intro.tex', 3, `% quick edit ${i}\n`);
    }
    await expect.poll(async () => (await getDocument(project.id, 'chapters/intro.tex')).text.match(/% quick edit/g)?.length).toBe(saves);

    // Wait for the dust to settle: at least one auto build, none in flight, the newest one succeeded.
    await expect
      .poll(
        async () => {
          const builds = await listBuilds(project.id);
          const fresh = builds.filter((b: Build) => !builds.slice(-baseline).some((o: Build) => o.id === b.id));
          const settled = fresh.length > 0 && fresh.every((b: Build) => ['succeeded', 'failed', 'canceled', 'interrupted'].includes(b.status));
          return settled ? fresh[0]?.status : 'pending';
        },
        { timeout: 120_000, intervals: [500] },
      )
      .toBe('succeeded');
    const { maxActive, seen } = await sampler.stop();

    const all = await listBuilds(project.id);
    const autoBuilds = all.length - baseline;
    expect(autoBuilds, 'auto build triggered').toBeGreaterThanOrEqual(1);
    expect(autoBuilds, `coalescing: ${autoBuilds} builds for ${saves} saves`).toBeLessThan(saves);
    expect(maxActive, 'never more than one executing build').toBeLessThanOrEqual(1);
    expect(seen.size).toBeGreaterThanOrEqual(baseline + 1);
    expect(all[0]?.trigger).toBe('auto');
    // The newest build contains the last edit (its PDF is fresh, not stale).
    await expect(buildStatus(page)).toContainText('PDF up to date');
  });

  test('broken edit: error in Problems with file:line, navigates to the line, previous PDF kept, next build clears it', async ({ page }) => {
    const { project } = await openBuiltThesis(page);
    const canvasesBefore = await pdfCanvases(page).count();
    expect(canvasesBefore).toBeGreaterThan(0);

    await openFile(page, 'chapters/intro.tex');
    await insertLineAndSave(page, 'chapters/intro.tex', 3, '\\undefinedcommandxyz\n');
    await buildButton(page).click();
    await expect.poll(async () => (await listBuilds(project.id))[0]?.status, { timeout: 110_000 }).toBe('failed');

    // Last valid PDF stays; the failure toast explains it.
    await expect(toastRegion(page).getByText('Build finished with errors. The last valid PDF is kept.')).toBeVisible();
    await expect(pdfCanvases(page).first()).toBeVisible();
    await expectPdfRendered(page, 2);
    await expect(buildStatus(page)).toContainText('Build failed');

    // Problems: the error with its file:line.
    await page.getByRole('tab', { name: /^Problems/ }).click();
    const problems = page.getByRole('list', { name: 'Problems' });
    const item = problems.getByRole('button', { name: /Undefined control sequence/i });
    await expect(item).toBeVisible();
    await expect(item).toContainText('chapters/intro.tex:3');

    // Activating it moves the editor cursor to that line, even from another file.
    await openFile(page, 'main.tex');
    await expect(editorTab(page, 'main.tex')).toHaveAttribute('aria-selected', 'true');
    await item.click();
    await expect(editorTab(page, 'chapters/intro.tex')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => (await editorCursor(page)).line).toBe(3);
    expect((await editorText(page)).split('\n')[2]).toBe('\\undefinedcommandxyz');

    // Fix and rebuild: the previous build's diagnostics are gone.
    await withLineRemoved(page, '\\undefinedcommandxyz');
    await page.keyboard.press(`${mod}+s`);
    await expect(editorTab(page, 'chapters/intro.tex')).not.toContainText('Unsaved changes');
    await buildButton(page).click();
    await expect.poll(async () => (await listBuilds(project.id))[0]?.status, { timeout: 110_000 }).toBe('succeeded');
    await expect(problems.getByRole('button', { name: /Undefined control sequence/i })).toHaveCount(0);
    await expect(toastRegion(page).getByText('Build finished with errors. The last valid PDF is kept.')).toBeHidden();
    await expect(buildStatus(page)).toContainText('PDF up to date');
  });

  test('cancel stops a long build and leaves no TeX process behind', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    fs.writeFileSync(
      path.join(dir, 'chapters', 'intro.tex'),
      '\\section{Spin}\n\\newcount\\spin\n\\loop\\advance\\spin by 1 \\ifnum\\spin<2000000000 \\repeat\nDone.\n',
    );
    const root = process.env.E2E_ROOT!;
    await openWorkspace(page, project.id);

    await buildButton(page).click();
    // The build is really compiling: a TeX process of this stack exists.
    await expect.poll(async () => (await listBuilds(project.id))[0]?.status, { timeout: 60_000 }).toBe('running');
    await expect.poll(() => texProcessesUnder(root).length, { timeout: 30_000 }).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Cancel build' }).click();
    await expect.poll(async () => (await listBuilds(project.id))[0]?.status, { timeout: 30_000 }).toBe('canceled');
    await expect(buildStatus(page)).toContainText('Build canceled');
    // "cancel ends the process tree": nothing of this stack's TeX is left.
    await expect.poll(() => texProcessesUnder(root), { timeout: 15_000 }).toEqual([]);
    // The slot is free again: a new build starts right away.
    fs.writeFileSync(path.join(dir, 'chapters', 'intro.tex'), '\\section{Quick}\nDone.\n');
    const next = await waitForBuild(project.id, (await startBuild(project.id)).id, 110_000);
    expect(next.status).toBe('succeeded');
  });

  test('PDF viewer: search, zoom and download', async ({ page }) => {
    await openBuiltThesis(page);
    const pane = pdfPane(page);

    // Search: a text that only exists later in the document moves the view and marks the hit.
    await pane.getByRole('button', { name: /^Search PDF/ }).click();
    const search = pane.getByRole('searchbox', { name: 'Search PDF' });
    await expect(pdfPageInput(page)).toHaveValue('1');
    await search.fill('Straße');
    await search.press('Enter');
    await expect.poll(async () => Number(await pdfPageInput(page).inputValue())).toBeGreaterThan(1);
    await expect(pane.locator('.pdf-search-hit').first()).toBeVisible();
    await search.fill('zzzqqqnotthere');
    await search.press('Enter');
    await expect(pane.getByText('No matches')).toBeVisible();
    await expect(search).toHaveAttribute('aria-invalid', 'true');

    // Zoom: value and rendered canvas size change.
    const zoomLabel = pane.getByRole('status', { name: /^Zoom: \d+%$/ });
    const percent = async () => Number(/(\d+)%/.exec((await zoomLabel.getAttribute('aria-label')) ?? '')?.[1]);
    const canvasWidth = async () => (await pdfCanvases(page).first().boundingBox())?.width ?? 0;
    // The zoom group shows only the percentage at rest; hovering it slides out − / + (focus keeps it open).
    await pane.getByRole('toolbar', { name: 'Zoom' }).hover();
    await pane.getByRole('button', { name: 'Zoom in' }).click();
    const z0 = await percent();
    const w0 = await canvasWidth();
    await pane.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(percent).toBeGreaterThan(z0);
    await expect.poll(canvasWidth).toBeGreaterThan(w0);
    const z1 = await percent();
    const w1 = await canvasWidth();
    await pane.getByRole('button', { name: 'Zoom out' }).click();
    await pane.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(percent).toBeLessThan(z1);
    await expect.poll(canvasWidth).toBeLessThan(w1);

    // Download: a real PDF.
    const [download] = await Promise.all([page.waitForEvent('download'), pane.getByRole('link', { name: 'Download PDF' }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    const file = await download.path();
    const head = fs.readFileSync(file).subarray(0, 5).toString('latin1');
    expect(head).toBe('%PDF-');
  });
});

/** Removes the first line equal to `line` from the active editor (leaves the buffer dirty). */
async function withLineRemoved(page: import('@playwright/test').Page, line: string) {
  const { withEditorView } = await import('../support/fixtures');
  const removed = await withEditorView(
    page,
    (view, needle: string) => {
      const doc = view.state.doc;
      for (let i = 1; i <= doc.lines; i++) {
        const l = doc.line(i);
        if (l.text === needle) {
          view.dispatch({ changes: { from: l.from, to: Math.min(l.to + 1, doc.length) } });
          view.focus();
          return true;
        }
      }
      return false;
    },
    line,
  );
  expect(removed).toBe(true);
}
