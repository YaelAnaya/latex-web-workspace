/** Shared Playwright fixtures and UI helpers. */
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { mintBrowserCode } from './api';

/** English UI, light theme: selectors use the en catalog (apps/web/src/lib/i18n/en.ts). */
export async function setPreferences(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      if (!localStorage.getItem('latexws.preferences.v1')) {
        localStorage.setItem(
          'latexws.preferences.v1',
          JSON.stringify({ state: { theme: 'light', language: 'en', editorFontSize: 14 }, version: 1 }),
        );
      }
    } catch {
      /* storage disabled */
    }
  });
}

export async function loginViaUi(page: Page, redirect?: string): Promise<void> {
  const code = await mintBrowserCode();
  await page.goto(redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : '/login');
  await page.getByLabel('Access code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

export const test = base.extend<{ loggedIn: Page }>({
  page: async ({ page }, use, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.stack ?? error.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    await setPreferences(page);
    await use(page);
    if (errors.length) await testInfo.attach('browser-errors', { body: errors.join('\n'), contentType: 'text/plain' });
    if (errors.length && testInfo.status !== testInfo.expectedStatus) console.log(`[browser errors] ${testInfo.title}\n${errors.join('\n')}`);
  },
  loggedIn: async ({ page }, use) => {
    await loginViaUi(page);
    await use(page);
  },
});

export { expect };

export const mod = 'ControlOrMeta';

/* ----------------------------- workspace ----------------------------- */

export async function openWorkspace(page: Page, projectId: string): Promise<void> {
  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole('tree', { name: 'Explorer' })).toBeVisible();
}

export function treeItem(page: Page, path: string): Locator {
  return page.locator(`[role="treeitem"][data-path="${path}"]`);
}

/** Clicks through the explorer (expanding parent folders) to open `path` in the editor. */
export async function openFile(page: Page, path: string): Promise<void> {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    const row = treeItem(page, dir);
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
  }
  await treeItem(page, path).click();
  await expect(editorTab(page, path)).toHaveAttribute('aria-selected', 'true');
  await expect(editorContent(page)).toBeVisible();
}

export function editorTab(page: Page, path: string): Locator {
  return page.locator(`[role="tab"][data-path="${path}"]`);
}

export function editorContent(page: Page): Locator {
  return page.locator('#editor-tabpanel .cm-content');
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Runs `body(view, arg)` in the page against the workspace's CodeMirror EditorView
 * (found the way EditorView.findFromDOM does: `.cm-content`.cmTile.root.view).
 */
export async function withEditorView<R, A = undefined>(page: Page, body: (view: any, arg: A) => R, arg?: A): Promise<R> {
  return page.locator('#editor-tabpanel .cm-editor').evaluate(
    (el, { src, arg }) => {
      const content = el.querySelector('.cm-content') as any;
      const view = content?.cmTile?.root?.view;
      if (!view) throw new Error('CodeMirror view not found');
      return new Function('view', 'arg', `return (${src})(view, arg);`)(view, arg);
    },
    { src: body.toString(), arg },
  ) as Promise<R>;
}

/** Full text of the active CodeMirror document (from the state, not the virtualised DOM). */
export async function editorText(page: Page): Promise<string> {
  return withEditorView(page, (view) => view.state.doc.toString() as string);
}

/** Cursor position as {line, col} (1-based). */
export async function editorCursor(page: Page): Promise<{ line: number; col: number }> {
  return withEditorView(page, (view) => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    return { line: line.number as number, col: (head - line.from + 1) as number };
  });
}

/** Moves the cursor to the first occurrence of `needle` (+ offset chars) and focuses the editor. */
export async function placeCursor(page: Page, needle: string, offset = 0): Promise<void> {
  await expect(editorContent(page)).toBeVisible();
  const ok = await withEditorView(
    page,
    (view, a: { needle: string; offset: number }) => {
      const index = (view.state.doc.toString() as string).indexOf(a.needle);
      if (index < 0) return false;
      view.dispatch({ selection: { anchor: index + a.offset }, scrollIntoView: true });
      view.focus();
      return true;
    },
    { needle, offset },
  );
  expect(ok, `"${needle}" not found in editor`).toBe(true);
}

export async function saveActive(page: Page): Promise<void> {
  await editorContent(page).focus();
  await page.keyboard.press(`${mod}+s`);
}

export async function expectClean(page: Page, path: string): Promise<void> {
  await expect(editorTab(page, path)).not.toContainText('Unsaved changes');
}

export async function expectDirty(page: Page, path: string): Promise<void> {
  await expect(editorTab(page, path)).toContainText('Unsaved changes');
}

export function statusBar(page: Page): Locator {
  return page.getByRole('contentinfo', { name: 'Status bar' });
}

export async function selectActivity(page: Page, name: 'Explorer' | 'Outline' | 'Bibliography' | 'Source control' | RegExp): Promise<void> {
  const button = page.getByRole('navigation', { name: 'Activity bar' }).getByRole('button', { name: typeof name === 'string' ? new RegExp(`^${name}`) : name });
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}
