/**
 * SyncTeX (PRD FR-08): "Forward: cursor → highlighted box on the right PDF page. Inverse: Alt+click on PDF text
 * → editor jumps to the source file and line. Never jumps misleadingly: a buffer with unsaved changes gets a
 * warning with recovery actions instead of a wrong location."
 */
import type { Page } from '@playwright/test';
import { fixtureProject, listBuilds, startBuild, waitForBuild } from '../support/api';
import { expectPdfRendered, pdfPane } from '../support/build';
import { editorContent, editorCursor, editorTab, editorText, expect, mod, openFile, openWorkspace, placeCursor, test, withEditorView } from '../support/fixtures';

const INTRO = 'chapters/intro.tex';

/** Trusted thesis, built through the API, workspace open with the PDF rendered and chapters/intro.tex active. */
async function openBuiltIntro(page: Page) {
  const fx = await fixtureProject('thesis', { trusted: true });
  const build = await waitForBuild(fx.project.id, (await startBuild(fx.project.id)).id, 110_000);
  expect(build.status, JSON.stringify(build)).toBe('succeeded');
  await openWorkspace(page, fx.project.id);
  await expectPdfRendered(page, 2);
  await openFile(page, INTRO);
  return fx;
}

/** 1-based source line of the first line containing `needle`. */
async function lineOf(page: Page, needle: string): Promise<number> {
  const text = await editorText(page);
  const index = text.split('\n').findIndex((l) => l.includes(needle));
  expect(index, `"${needle}" in editor`).toBeGreaterThanOrEqual(0);
  return index + 1;
}

test.describe('synctex', () => {
  test('forward: cursor in a paragraph highlights the matching spot on the PDF page (shortcut and button)', async ({ page }) => {
    await openBuiltIntro(page);
    const pane = pdfPane(page);
    const needle = 'Párrafo de relleno número 5';
    await expect(pane.locator('.pdf-sync-box')).toHaveCount(0);

    // Keyboard: Mod+Shift+Enter with the editor focused.
    await placeCursor(page, needle, 4);
    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+Shift+Enter`);
    const box = pane.locator('.pdf-sync-box').first();
    await expect(box).toBeAttached();
    await expectBoxesInParagraph(page, 'número 5 para generar', 'número 6 para generar');

    // The highlight fades out by itself.
    await expect(pane.locator('.pdf-sync-box')).toHaveCount(0, { timeout: 10_000 });

    // Toolbar button, another paragraph.
    await placeCursor(page, 'Párrafo de relleno número 9', 4);
    await pane.getByRole('button', { name: 'Go to PDF from cursor' }).click();
    await expect(pane.locator('.pdf-sync-box').first()).toBeAttached();
    await expectBoxesInParagraph(page, 'número 9 para generar', 'número 10 para generar');
  });

  test('inverse: Alt+click on PDF text jumps the editor to chapters/intro.tex at that line', async ({ page }) => {
    await openBuiltIntro(page);
    const pane = pdfPane(page);
    const needle = 'Párrafo de relleno número 7';
    const expectedLine = await lineOf(page, needle);

    // Move the editor away so the jump is observable.
    await openFile(page, 'main.tex');
    await expect(editorTab(page, 'main.tex')).toHaveAttribute('aria-selected', 'true');

    const span = await findPdfSpan(page, 'número 7 para generar');
    const rect = (await span.boundingBox())!;
    await page.mouse.move(rect.x + 40, rect.y + rect.height / 2);
    await page.keyboard.down('Alt');
    await page.mouse.click(rect.x + 40, rect.y + rect.height / 2);
    await page.keyboard.up('Alt');

    await expect(editorTab(page, INTRO)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => Math.abs((await editorCursor(page)).line - expectedLine), { message: `cursor near line ${expectedLine}` }).toBeLessThanOrEqual(1);
    await expect(pane.getByRole('status').filter({ hasText: 'SyncTeX' })).toHaveCount(0);
  });

  test('inverse keyboard alternative: "Go to source from this point" opens the source of the visible page', async ({ page }) => {
    await openBuiltIntro(page);
    const pane = pdfPane(page);
    await openFile(page, 'main.tex');
    // Scroll the PDF to a page of body text, then use the toolbar action (centre of the visible page).
    await pane.getByRole('button', { name: /^Search PDF/ }).click();
    await pane.getByRole('searchbox', { name: 'Search PDF' }).fill('número 7 para generar');
    await pane.getByRole('searchbox', { name: 'Search PDF' }).press('Enter');
    await expect(pane.locator('.pdf-search-hit').first()).toBeVisible();
    await pane.getByRole('button', { name: 'Go to source from this point' }).click();
    await expect(editorTab(page, INTRO)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => (await editorCursor(page)).line).toBeGreaterThan(1);
  });

  test('dirty buffer: forward sync warns with recovery actions and neither jumps nor highlights', async ({ page }) => {
    const { project } = await openBuiltIntro(page);
    const pane = pdfPane(page);
    await placeCursor(page, 'Párrafo de relleno número 5', 4);
    await withEditorView(page, (view) => {
      const pos = view.state.selection.main.head;
      view.dispatch({ changes: { from: pos, insert: ' extra' }, selection: { anchor: pos + 6 } });
    });
    await expect(editorTab(page, INTRO)).toContainText('Unsaved changes');
    const scrollTop = () => pane.locator('div[tabindex="0"]').evaluate((el) => el.scrollTop);
    const before = await scrollTop();

    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+Shift+Enter`);
    const warning = pane.getByRole('status').filter({ hasText: 'The file has unsaved changes; the position would not match the PDF.' });
    await expect(warning).toBeVisible();
    await expect(warning.getByRole('button', { name: 'Save and build' })).toBeVisible();
    await expect(warning.getByRole('button', { name: 'Dismiss' })).toBeVisible();
    await expect(pane.locator('.pdf-sync-box')).toHaveCount(0);
    expect(await scrollTop()).toBe(before);

    // Same through the toolbar button; the buffer is untouched.
    await pane.getByRole('button', { name: 'Dismiss' }).click();
    await expect(warning).toBeHidden();
    await pane.getByRole('button', { name: 'Go to PDF from cursor' }).click();
    await expect(warning).toBeVisible();
    await expect(editorTab(page, INTRO)).toContainText('Unsaved changes');

    // Recovery: "Save and build" saves, rebuilds, and forward sync then works.
    const buildsBefore = (await listBuilds(project.id)).length;
    await warning.getByRole('button', { name: 'Save and build' }).click();
    await expect(editorTab(page, INTRO)).not.toContainText('Unsaved changes');
    await expect.poll(async () => (await listBuilds(project.id)).length).toBeGreaterThan(buildsBefore);
    await expect.poll(async () => (await listBuilds(project.id))[0]?.status, { timeout: 110_000 }).toBe('succeeded');
    await expect(warning).toBeHidden();
    // (the dirty edit split the word "Párrafo", so anchor on the paragraph number instead)
    await placeCursor(page, 'número 5 para', 3);
    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+Shift+Enter`);
    await expect(pane.locator('.pdf-sync-box').first()).toBeAttached();
    await expectBoxesInParagraph(page, 'número 5 para generar', 'número 6 para generar');
  });
});

/** The PDF text-layer span containing `text`, scrolled into view (paging through the document if needed). */
async function findPdfSpan(page: Page, text: string) {
  const pane = pdfPane(page);
  const search = pane.getByRole('searchbox', { name: 'Search PDF' });
  if (!(await search.isVisible())) await pane.getByRole('button', { name: /^Search PDF/ }).click();
  await search.fill(text);
  await search.press('Enter');
  const span = pane.locator('.pdf-text-layer span', { hasText: text }).first();
  await expect(span).toBeVisible();
  await span.scrollIntoViewIfNeeded();
  return span;
}

/**
 * Every highlighted box lies inside the paragraph that starts with `startText` (text-layer line) and ends where the
 * one starting with `nextText` begins. SyncTeX returns one box per typeset line of the source line, in its own order,
 * so we check the paragraph extent rather than a specific line.
 */
async function expectBoxesInParagraph(page: Page, startText: string, nextText: string) {
  const pane = pdfPane(page);
  await expect(pane.locator('.pdf-sync-box').first()).toBeAttached();
  await expect(pane.locator('.pdf-text-layer span', { hasText: startText }).first()).toBeAttached();
  await expect
    .poll(
      () =>
        pane.evaluate(
          (root, a: { startText: string; nextText: string }) => {
            const pageOf = (el: Element) => Number(el.closest('[data-page-number]')?.getAttribute('data-page-number'));
            const spanWith = (t: string) => Array.from(root.querySelectorAll('.pdf-text-layer span')).find((e) => (e.textContent ?? '').includes(t));
            const start = spanWith(a.startText);
            const next = spanWith(a.nextText);
            const boxes = Array.from(root.querySelectorAll('.pdf-sync-box'));
            if (!start || boxes.length === 0) return 'no start span or boxes';
            const s = start.getBoundingClientRect();
            const problems: string[] = [];
            for (const box of boxes) {
              const b = box.getBoundingClientRect();
              const samePage = pageOf(box) === pageOf(start);
              if (!samePage && pageOf(box) !== pageOf(start) + 1) problems.push(`box on page ${pageOf(box)}, paragraph starts on ${pageOf(start)}`);
              if (samePage && b.top < s.top - 3) problems.push(`box above paragraph (${b.top} < ${s.top})`);
              if (samePage && next && pageOf(next) === pageOf(start) && b.bottom > next.getBoundingClientRect().top + 3) problems.push('box below paragraph');
            }
            return problems.length ? problems.join('; ') : 'ok';
          },
          { startText, nextText },
        ),
      { message: 'sync boxes inside the paragraph' },
    )
    .toBe('ok');
}
