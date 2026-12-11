/**
 * LSP features through the real TexLab (FR-03 completion, FR-04 hover, FR-05 navigation, FR-10 outline).
 *
 * PRD evidence:
 *  - FR-03 "completion of commands/environments/labels/citations from TexLab; nothing invented when LSP is off"
 *  - FR-04 "hover shows the content TexLab returned, sanitised, never invented"
 *  - FR-05 "F12 go to definition (cross-file), Shift+F12 references"
 *  - FR-10 "outline of the active document from TexLab symbols, refreshed on unsaved edits, click navigates"
 *  - untrusted projects: LSP disabled with an explanation (status bar + outline), no completion popup.
 */
import { fixtureProject } from '../support/api';
import {
  editorContent,
  editorCursor,
  editorTab,
  editorText,
  expect,
  openFile,
  openWorkspace,
  placeCursor,
  selectActivity,
  statusBar,
  test,
  withEditorView,
} from '../support/fixtures';
import type { Page } from '@playwright/test';

const popup = (page: Page) => page.locator('.cm-tooltip-autocomplete');
const options = (page: Page) => page.locator('.cm-tooltip-autocomplete [role="option"]');

async function openThesisMain(page: Page, trusted = true): Promise<string> {
  const { project } = await fixtureProject('thesis', { trusted });
  await openWorkspace(page, project.id);
  await openFile(page, 'main.tex');
  return project.id;
}

async function waitTexlabReady(page: Page): Promise<void> {
  await expect(statusBar(page)).toContainText('TexLab ready', { timeout: 60_000 });
}

/**
 * CodeMirror ignores accept (Enter/click) for `interactionDelay` (75 ms) after the popup (re)renders, to avoid
 * accidental acceptance. Wait (event-driven, by popup age) until the open popup is old enough.
 */
async function waitAcceptable(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector('.cm-tooltip-autocomplete');
        if (!el) return false;
        const w = window as unknown as { __acEl?: Element; __acAt?: number };
        if (w.__acEl !== el) {
          w.__acEl = el;
          w.__acAt = performance.now();
        }
        return performance.now() - (w.__acAt ?? 0) >= 200;
      }),
    )
    .toBe(true);
}

/** Opens a new empty line after `anchor` (cursor there, Enter) and returns once the editor holds it. */
async function newLineAfter(page: Page, anchor: string): Promise<void> {
  await placeCursor(page, anchor, anchor.length);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
}

/** Viewport coordinates of the text at `needle` + offset in the active editor. */
async function coordsOf(page: Page, needle: string, offset: number): Promise<{ x: number; y: number }> {
  const point = await withEditorView(
    page,
    (view, a: { needle: string; offset: number }) => {
      const index = (view.state.doc.toString() as string).indexOf(a.needle);
      if (index < 0) return null;
      view.dispatch({ selection: { anchor: index + a.offset }, scrollIntoView: true });
      return new Promise((resolve) =>
        requestAnimationFrame(() => {
          const c = view.coordsAtPos(index + a.offset);
          resolve(c ? { x: (c.left + c.right) / 2, y: (c.top + c.bottom) / 2 } : null);
        }),
      );
    },
    { needle, offset },
  );
  expect(point, `"${needle}" not visible in editor`).not.toBeNull();
  return point as { x: number; y: number };
}

test.describe('LSP (trusted project, real TexLab)', () => {
  test('typing a user macro prefix offers \\thesistitle and accepting inserts it (FR-03)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);

    await newLineAfter(page, '\\tableofcontents');
    await page.keyboard.type('\\thesis');
    await expect(popup(page)).toBeVisible({ timeout: 20_000 });
    const item = options(page).filter({ hasText: 'thesistitle' }).first();
    await expect(item).toBeVisible();

    await waitAcceptable(page);
    await item.click();
    await expect(popup(page)).toBeHidden();
    // Valid edit: the partial word was replaced, not duplicated.
    const text = await editorText(page);
    expect(text).toContain('\\tableofcontents\n\\thesistitle');
    expect(text).not.toContain('\\thesis\\thesistitle');
    await expect(editorTab(page, 'main.tex')).toContainText('Unsaved changes');
  });

  test('Ctrl+Space opens completion explicitly and Enter accepts (FR-03)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);

    await newLineAfter(page, '\\tableofcontents');
    await page.keyboard.type('\\thesi');
    await expect(popup(page)).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Escape');
    await expect(popup(page)).toBeHidden();

    await page.keyboard.press('Control+Space');
    await expect(popup(page)).toBeVisible({ timeout: 20_000 });
    await expect(options(page).filter({ hasText: 'thesistitle' }).first()).toBeVisible();
    await waitAcceptable(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => editorText(page)).toContain('\\tableofcontents\n\\thesistitle');
  });

  test('inside \\cite{ the bibliography keys are offered and accepting inserts the key (FR-03)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);

    await newLineAfter(page, '\\tableofcontents');
    await page.keyboard.type('\\cite{');
    await expect(popup(page)).toBeVisible({ timeout: 20_000 });
    for (const key of ['knuth1984', 'lamport1994', 'doe2020']) {
      await expect(options(page).filter({ hasText: key }).first()).toBeVisible();
    }

    await waitAcceptable(page);
    await options(page).filter({ hasText: 'lamport1994' }).first().click();
    await expect(popup(page)).toBeHidden();
    await expect.poll(() => editorText(page)).toMatch(/\\tableofcontents\n\\cite\{lamport1994\}/);
  });

  test('hover on \\ref{sec:intro} shows what TexLab returned, and nothing on plain text (FR-04)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);

    const hover = page.locator('.cm-tooltip-hover');
    // Plain prose: TexLab has no hover → no invented documentation.
    const prose = await coordsOf(page, 'Como se describe', 3);
    await page.mouse.move(prose.x, prose.y);
    await page.mouse.move(prose.x + 2, prose.y);
    await expect(hover).toHaveCount(0, { timeout: 2_000 });

    const target = await coordsOf(page, '\\ref{sec:intro}', 7);
    await page.mouse.move(target.x - 10, target.y - 30);
    await page.mouse.move(target.x, target.y, { steps: 5 });
    await expect(hover).toBeVisible({ timeout: 20_000 });
    // Rendered by hover-render.ts as text nodes only (no links, no injected markup).
    await expect(hover.locator('.cm-lsp-hover')).toBeVisible();
    await expect(hover).toContainText(/Introducci/i);
    await expect(hover.locator('a, img, script')).toHaveCount(0);
  });

  test('F12 on \\ref{sec:intro} jumps to the \\label in chapters/intro.tex (FR-05)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);

    await placeCursor(page, '\\ref{sec:intro}', 8);
    await page.keyboard.press('F12');

    await expect(editorTab(page, 'chapters/intro.tex')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => editorText(page)).toContain('\\label{sec:intro}');
    await expect.poll(async () => (await editorCursor(page)).line).toBe(1);
    const line = await withEditorView(page, (view) => view.state.doc.lineAt(view.state.selection.main.head).text as string);
    expect(line).toContain('\\label{sec:intro}');
  });

  test('Shift+F12 on a label lists its references in the references panel (FR-05)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);

    await placeCursor(page, '\\ref{sec:intro}', 8);
    await page.keyboard.press('Shift+F12');
    await expect(page.getByRole('tab', { name: 'References' })).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
    const panel = page.getByRole('tabpanel', { name: 'References' });
    await expect(panel).toContainText(/references to “sec:intro”/i, { timeout: 20_000 });
    await expect(panel).toContainText('chapters/intro.tex');
    await expect(panel).toContainText('main.tex');
    await expect(panel).not.toContainText('No references');
  });

  test('outline shows the sections of the active document, follows unsaved edits and navigates on click (FR-10)', async ({ loggedIn: page }) => {
    await openThesisMain(page);
    await waitTexlabReady(page);
    await selectActivity(page, 'Outline');

    const tree = page.getByRole('tree', { name: 'Outline' });
    await expect(tree).toBeVisible({ timeout: 20_000 });
    await expect(tree.getByRole('treeitem', { name: /Resultados/ })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /Conclusiones/ })).toBeVisible();

    // A \section typed into the (unsaved) buffer shows up after the debounce.
    await placeCursor(page, '\\bibliographystyle', 0);
    await page.keyboard.type('\\section{Extra seccion}\n');
    await expect(editorTab(page, 'main.tex')).toContainText('Unsaved changes');
    const extra = tree.getByRole('treeitem', { name: /Extra seccion/ });
    await expect(extra).toBeVisible({ timeout: 20_000 });

    // Clicking an entry moves the cursor to it.
    await tree.getByRole('treeitem', { name: /Conclusiones/ }).locator('[data-outline-row]').first().click();
    await expect.poll(async () => withEditorView(page, (view) => view.state.doc.lineAt(view.state.selection.main.head).text as string)).toContain('Conclusiones');

    await extra.locator('[data-outline-row]').first().click();
    await expect.poll(async () => withEditorView(page, (view) => view.state.doc.lineAt(view.state.selection.main.head).text as string)).toContain('Extra seccion');
    // The jump places a caret (it must not select the whole section: the next keystroke would replace it).
    expect(await withEditorView(page, (view) => view.state.selection.main.empty as boolean)).toBe(true);

    // Switching documents swaps the outline to the other file's sections.
    await selectActivity(page, 'Explorer');
    await openFile(page, 'chapters/intro.tex');
    await selectActivity(page, 'Outline');
    await expect(tree.getByRole('treeitem', { name: /Introducción/ })).toBeVisible({ timeout: 20_000 });
    await expect(tree.getByRole('treeitem', { name: /Resultados/ })).toHaveCount(0);
  });
});

test.describe('LSP (untrusted project)', () => {
  test('status bar says LSP is disabled, outline is unavailable and no completion popup appears (FR-03/10)', async ({ loggedIn: page }) => {
    await openThesisMain(page, false);
    await expect(statusBar(page)).toContainText('LSP disabled — trust the project');
    await expect(statusBar(page)).not.toContainText('TexLab ready');

    await selectActivity(page, 'Outline');
    await expect(page.getByText('The outline uses TexLab, which is unavailable (or the project is not trusted).')).toBeVisible();
    await expect(page.getByRole('tree', { name: 'Outline' })).toHaveCount(0);

    await editorContent(page).click();
    await newLineAfter(page, '\\tableofcontents');
    await page.keyboard.type('\\thesis');
    // Give completion every chance: automatic typing plus the explicit shortcut.
    await page.keyboard.press('Control+Space');
    await expect.poll(() => editorText(page)).toContain('\\tableofcontents\n\\thesis');
    await expect(popup(page)).toHaveCount(0);
  });
});
