/**
 * Editor and files (FR-01, FR-02, FR-12) — PRD §3:
 *  FR-01: "edit and save without modifying other files; detect external modification and offer
 *          reload/keep/compare; ... Deleting/renaming requires resolving affected buffers."
 *  FR-02: "Fixture with Unicode, CRLF and comments is preserved on save; replace is reversible;
 *          tabs keep cursor and scroll."
 *  FR-12: "... persisting a draft; ... compare with disk, restore without silently overwriting;
 *          cancelling restore keeps the recovery option."
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { copyFixture, fixtureProject, registerProject, uniqueName } from '../support/api';
import { restartApi } from '../support/stack';
import {
  editorContent,
  editorCursor,
  editorTab,
  editorText,
  expect,
  expectClean,
  expectDirty,
  mod,
  openFile,
  openEditor,
  placeCursor,
  saveActive,
  setPreferences,
  statusBar,
  test,
  treeItem,
  withEditorView,
} from '../support/fixtures';

/** sha256 of every file under `dir`, keyed by relative path. */
function hashTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(next);
      else out[next] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, next))).digest('hex');
    }
  };
  walk('');
  return out;
}

const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

/** Types at the end of the line holding `needle`. */
async function typeAtEndOfLine(page: Page, needle: string, text: string): Promise<void> {
  await placeCursor(page, needle, needle.length);
  await page.keyboard.press('End');
  await page.keyboard.type(text);
}

interface Draft {
  path: string;
  text?: string;
  generation: string;
}

/** Drafts are a browser-editor-only API: it requires a client declaring `web` (like the SPA does). */
async function listDrafts(page: Page, projectId: string, file?: string): Promise<Draft[]> {
  const res = await page.request.get(`/api/v1/projects/${projectId}/drafts${file ? `?path=${encodeURIComponent(file)}` : ''}`, {
    headers: { 'X-Latexws-Client': 'web' },
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { items: Draft[] }).items;
}

async function waitForServerDraft(page: Page, projectId: string, file: string, contains: string): Promise<void> {
  await expect
    .poll(async () => (await listDrafts(page, projectId, file))[0]?.text ?? null, { timeout: 20_000, message: 'draft persisted on the server' })
    .toContain(contains);
}

test.describe('save without collateral changes (FR-01, FR-02)', () => {
  test('editing main.tex and saving with Mod+S changes only that file, byte for byte', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    const original = read(dir, 'main.tex');

    await openEditor(page, project.id);
    await openFile(page, 'main.tex');
    await typeAtEndOfLine(page, '\\date{}', '\n% edited by e2e');
    await expectDirty(page, 'main.tex');
    // Nothing is written until saving.
    expect(hashTree(dir)).toEqual(before);

    await saveActive(page);
    await expectClean(page, 'main.tex');

    const expected = original.replace('\\date{}', '\\date{}\n% edited by e2e');
    expect(read(dir, 'main.tex')).toBe(expected);
    const after = hashTree(dir);
    const changed = Object.keys(after).filter((f) => after[f] !== before[f]);
    expect(changed).toEqual(['main.tex']);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
  });

  test('a UTF-8 BOM + CRLF + Unicode + comments file keeps its bytes except the edited line', async ({ page }) => {
    const name = uniqueName('crlf');
    const dir = copyFixture('thesis', name);
    const lines = ['% comentário: café, niño ñandú', '\\section{Año nuevo}', 'La Straße 😀 mide 100\\% más. % otro comentario', 'Línea intacta ß é ñ', '% fin'];
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    fs.writeFileSync(path.join(dir, 'notes.tex'), Buffer.concat([bom, Buffer.from(lines.join('\r\n') + '\r\n', 'utf8')]));
    const project = await registerProject(name, { settings: { autoBuild: false } });
    const before = hashTree(dir);

    await openEditor(page, project.id);
    await openFile(page, 'notes.tex');
    await expect.poll(() => editorText(page)).toContain('Straße 😀');
    await expect(statusBar(page)).toContainText(/UTF-8 with BOM · crlf/i);
    // The editor works on LF internally; the line ending is metadata.
    expect(await editorText(page)).not.toContain('\r');

    await typeAtEndOfLine(page, 'Línea intacta', ' ñandú');
    await saveActive(page);
    await expectClean(page, 'notes.tex');

    const expectedLines = [...lines];
    expectedLines[3] = 'Línea intacta ß é ñ ñandú';
    const expected = Buffer.concat([bom, Buffer.from(expectedLines.join('\r\n') + '\r\n', 'utf8')]);
    const actual = fs.readFileSync(path.join(dir, 'notes.tex'));
    expect(actual.subarray(0, 3).equals(bom), 'BOM kept').toBe(true);
    expect(actual.equals(expected), `bytes differ:\n${JSON.stringify(actual.toString('utf8'))}`).toBe(true);
    // Every line ending is still CRLF (no bare LF).
    expect(actual.toString('utf8').replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);

    const after = hashTree(dir);
    expect(Object.keys(after).filter((f) => after[f] !== before[f])).toEqual(['notes.tex']);
    await expect(statusBar(page)).toContainText(/UTF-8 with BOM · crlf/i);
  });
});

test.describe('external modification (FR-01)', () => {
  test('a clean tab is reloaded automatically and the user is told', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await openFile(page, 'refs.bib');
    await expect.poll(() => editorText(page)).toContain('knuth1984');

    const replaced = read(dir, 'refs.bib') + '\n@misc{external2024,\n  title = {Added outside},\n}\n';
    fs.writeFileSync(path.join(dir, 'refs.bib'), replaced);

    await expect.poll(() => editorText(page), { timeout: 20_000 }).toContain('external2024');
    expect(await editorText(page)).toBe(replaced);
    await expectClean(page, 'refs.bib');
    await expect(statusBar(page)).toContainText('“refs.bib” changed outside the editor and was reloaded.');
    await expect(page.getByRole('button', { name: 'Keep mine' })).toHaveCount(0);
  });

  test('a dirty tab shows the conflict banner; Compare then "Reload from disk" takes the disk version', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await openFile(page, 'refs.bib');
    await typeAtEndOfLine(page, '@book{knuth1984,', ' % mine');
    await expectDirty(page, 'refs.bib');

    const original = read(dir, 'refs.bib');
    const external = original.replace('doe2020', 'doe2020changed');
    expect(external).not.toBe(original);
    fs.writeFileSync(path.join(dir, 'refs.bib'), external);

    const banner = page.getByText('“refs.bib” changed outside the editor and you have unsaved changes.');
    await expect(banner).toBeVisible({ timeout: 20_000 });
    for (const label of ['Compare', 'Reload from disk', 'Keep mine']) {
      await expect(page.getByRole('button', { name: label, exact: true }).first()).toBeVisible();
    }
    // Nothing was overwritten behind the user's back.
    expect(read(dir, 'refs.bib')).toBe(external);
    expect(await editorText(page)).toContain('% mine');

    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    const compare = page.getByRole('dialog', { name: 'Compare “refs.bib”' });
    await expect(compare).toBeVisible();
    await expect(compare).toContainText('Disk');
    await expect(compare).toContainText('Your version');
    // Diff direction: disk (−) → mine (+).
    await expect(compare.getByRole('row', { name: /removed .*doe2020changed/ })).toBeVisible();
    await expect(compare.getByRole('row', { name: /added .*% mine/ })).toBeVisible();

    await compare.getByRole('button', { name: 'Reload from disk' }).click();
    await expect(compare).toBeHidden();
    await expect(banner).toBeHidden();
    await expect.poll(() => editorText(page)).toBe(external);
    await expectClean(page, 'refs.bib');
    expect(read(dir, 'refs.bib')).toBe(external);
  });

  test('"Keep mine" keeps the buffer and a later save overwrites the external change deliberately', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await openFile(page, 'refs.bib');
    await typeAtEndOfLine(page, '@book{knuth1984,', ' % mine');
    const mine = await editorText(page);

    fs.writeFileSync(path.join(dir, 'refs.bib'), '% replaced externally\n');
    await expect(page.getByText('“refs.bib” changed outside the editor and you have unsaved changes.')).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: 'Keep mine', exact: true }).click();
    await expect(page.getByText('“refs.bib” changed outside the editor and you have unsaved changes.')).toBeHidden();
    await expectDirty(page, 'refs.bib');
    expect(await editorText(page)).toBe(mine);
    expect(read(dir, 'refs.bib')).toBe('% replaced externally\n');

    await saveActive(page);
    await expectClean(page, 'refs.bib');
    await expect.poll(() => read(dir, 'refs.bib')).toBe(mine);
  });
});

test.describe('explorer file operations (FR-01)', () => {
  test('create, rename and delete a file through the explorer, verified on disk', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openEditor(page, project.id);

    // Create
    await page.getByRole('button', { name: 'New file', exact: true }).click();
    const create = page.getByRole('dialog', { name: 'New file' });
    await create.getByLabel('Path').fill('extra.tex');
    await create.getByRole('button', { name: 'Create' }).click();
    await expect(create).toBeHidden();
    await expect(treeItem(page, 'extra.tex')).toBeVisible();
    await expect(editorTab(page, 'extra.tex')).toHaveAttribute('aria-selected', 'true');
    expect(fs.existsSync(path.join(dir, 'extra.tex'))).toBe(true);

    // Rename (through the row's action menu)
    await treeItem(page, 'extra.tex').hover();
    await page.getByRole('button', { name: 'Actions for “extra.tex”' }).click();
    await page.getByRole('menuitem', { name: /^Rename/ }).click();
    const rename = page.getByRole('dialog', { name: 'Rename “extra.tex”' });
    await rename.getByLabel('Path').fill('chapters/renamed.tex');
    await rename.getByRole('button', { name: 'Rename' }).click();
    await expect(rename).toBeHidden();
    await expect.poll(() => fs.existsSync(path.join(dir, 'chapters', 'renamed.tex'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'extra.tex'))).toBe(false);
    // The open tab follows the file.
    await expect(editorTab(page, 'chapters/renamed.tex')).toBeVisible();
    await expect(editorTab(page, 'extra.tex')).toHaveCount(0);
    await expect(treeItem(page, 'chapters/renamed.tex')).toBeVisible();

    // Delete (confirmation first, nothing happens on Cancel)
    await treeItem(page, 'chapters/renamed.tex').hover();
    await page.getByRole('button', { name: 'Actions for “renamed.tex”' }).click();
    await page.getByRole('menuitem', { name: /^Delete/ }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete “renamed.tex”?' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('“chapters/renamed.tex” will be deleted from disk.');
    await expect(confirm).toContainText('Affected open tabs (1):');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    expect(fs.existsSync(path.join(dir, 'chapters', 'renamed.tex'))).toBe(true);

    await treeItem(page, 'chapters/renamed.tex').focus();
    await page.keyboard.press('Delete');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(confirm).toBeHidden();
    await expect.poll(() => fs.existsSync(path.join(dir, 'chapters', 'renamed.tex'))).toBe(false);
    await expect(treeItem(page, 'chapters/renamed.tex')).toHaveCount(0);
    await expect(editorTab(page, 'chapters/renamed.tex')).toHaveCount(0);
    // The rest of the project is untouched.
    expect(Object.keys(hashTree(dir)).sort()).toEqual(['chapters/intro.tex', 'chapters/method.tex', 'main.tex', 'refs.bib']);
  });

  test('deleting a file with unsaved changes is blocked until the buffer is resolved', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await openFile(page, 'chapters/intro.tex');
    await typeAtEndOfLine(page, '\\subsection{Motivación}', ' % wip');
    await expectDirty(page, 'chapters/intro.tex');

    await treeItem(page, 'chapters/intro.tex').focus();
    await page.keyboard.press('Delete');
    const confirm = page.getByRole('alertdialog', { name: 'Delete “intro.tex”?' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('Affected open tabs (1):');
    await expect(confirm).toContainText('Save or discard the unsaved changes before deleting.');
    await expect(confirm.getByRole('button', { name: 'Delete' })).toBeDisabled();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    expect(fs.existsSync(path.join(dir, 'chapters', 'intro.tex'))).toBe(true);

    // Resolve the buffer (save) and the delete goes through.
    await saveActive(page);
    await expectClean(page, 'chapters/intro.tex');
    await treeItem(page, 'chapters/intro.tex').focus();
    await page.keyboard.press('Delete');
    await expect(confirm.getByRole('button', { name: 'Delete' })).toBeEnabled();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect.poll(() => fs.existsSync(path.join(dir, 'chapters', 'intro.tex'))).toBe(false);
  });

  test('renaming a file with unsaved changes requires resolving the buffer: Cancel keeps everything, "Save and rename" saves first', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const original = read(dir, 'chapters/method.tex');
    await openEditor(page, project.id);
    await openFile(page, 'chapters/method.tex');
    const firstLine = original.split('\n')[0]!;
    await typeAtEndOfLine(page, firstLine, ' % wip');
    await expectDirty(page, 'chapters/method.tex');

    await treeItem(page, 'chapters/method.tex').focus();
    await page.keyboard.press('F2');
    const rename = page.getByRole('dialog', { name: 'Rename “method.tex”' });
    await rename.getByLabel('Path').fill('chapters/approach.tex');
    await expect(rename).toContainText('Unsaved tabs affected (1):');
    await expect(rename.getByRole('button', { name: 'Rename', exact: true })).toHaveCount(0);

    // Cancel: nothing moves, the buffer stays dirty.
    await rename.getByRole('button', { name: 'Cancel' }).click();
    await expect(rename).toBeHidden();
    expect(read(dir, 'chapters/method.tex')).toBe(original);
    expect(fs.existsSync(path.join(dir, 'chapters', 'approach.tex'))).toBe(false);
    await expectDirty(page, 'chapters/method.tex');

    // Save and rename: the edit is written first, then the file moves; the tab follows, clean.
    await treeItem(page, 'chapters/method.tex').focus();
    await page.keyboard.press('F2');
    await rename.getByLabel('Path').fill('chapters/approach.tex');
    await rename.getByRole('button', { name: 'Save and rename' }).click();
    await expect(rename).toBeHidden();
    await expect.poll(() => fs.existsSync(path.join(dir, 'chapters', 'approach.tex'))).toBe(true);
    expect(read(dir, 'chapters/approach.tex')).toBe(original.replace(firstLine, `${firstLine} % wip`));
    expect(fs.existsSync(path.join(dir, 'chapters', 'method.tex'))).toBe(false);
    await expect(editorTab(page, 'chapters/approach.tex')).toBeVisible();
    await expectClean(page, 'chapters/approach.tex');
    expect(await editorText(page)).toContain(`${firstLine} % wip`);
  });

  test('renaming a file with a clean open tab renames directly and the tab follows', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const original = read(dir, 'chapters/method.tex');
    await openEditor(page, project.id);
    await openFile(page, 'chapters/method.tex');
    await expectClean(page, 'chapters/method.tex');

    await treeItem(page, 'chapters/method.tex').focus();
    await page.keyboard.press('F2');
    const rename = page.getByRole('dialog', { name: 'Rename “method.tex”' });
    await rename.getByLabel('Path').fill('chapters/approach.tex');
    await expect(rename).not.toContainText('Unsaved tabs affected');
    await rename.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect.poll(() => fs.existsSync(path.join(dir, 'chapters', 'approach.tex'))).toBe(true);
    expect(read(dir, 'chapters/approach.tex')).toBe(original);
    await expect(editorTab(page, 'chapters/approach.tex')).toBeVisible();
    await expectClean(page, 'chapters/approach.tex');
  });
});

test.describe('editor behaviour (FR-02)', () => {
  test('a selection on the active line stays visible (the line highlight is translucent)', async ({ page }) => {
    const { project } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await openFile(page, 'main.tex');
    await placeCursor(page, '\\author{Fixture Author}', 0);
    await page.keyboard.press('Shift+End');

    const active = page.locator('.cm-activeLine');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText('Fixture Author');
    await expect(page.locator('.cm-selectionBackground').first()).toBeVisible();
    // The selection layer sits behind the text, so the active-line background must let it through.
    const alpha = await active.evaluate((el) => {
      const bg = getComputedStyle(el).backgroundColor;
      const parts = bg.match(/[\d.]+/g)?.map(Number) ?? [];
      return bg.startsWith('rgba') || bg.includes('/') ? (parts[3] ?? 1) : 1;
    });
    expect(alpha).toBeLessThan(0.2);
  });

  test('search & replace replaces every match and a single undo restores the original text', async ({ page }) => {
    const { project } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await openFile(page, 'main.tex');
    const original = await editorText(page);
    expect(original.match(/\\section\{/g)?.length).toBeGreaterThanOrEqual(2);

    await editorContent(page).click();
    await page.keyboard.press(`${mod}+f`);
    const search = page.locator('.cm-search');
    await expect(search).toBeVisible();
    await search.locator('input[name="search"]').fill('\\section{');
    await search.locator('input[name="replace"]').fill('\\subsection{');
    await search.getByRole('button', { name: 'replace all' }).click();
    await expect.poll(() => editorText(page)).toBe(original.replaceAll('\\section{', '\\subsection{'));
    await expectDirty(page, 'main.tex');

    // Undo from the editor (the search panel keeps focus after replacing).
    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => editorText(page)).toBe(original);
    // And redo brings the replacement back (history is intact).
    await page.keyboard.press(`${mod}+Shift+Z`);
    await expect.poll(() => editorText(page)).toBe(original.replaceAll('\\section{', '\\subsection{'));
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => editorText(page)).toBe(original);
  });

  test('tabs keep their cursor position and scroll when switching back and forth', async ({ page }) => {
    const { project } = await fixtureProject('thesis');
    await openEditor(page, project.id);

    await openFile(page, 'chapters/intro.tex');
    await placeCursor(page, 'Párrafo de relleno número 9', 10);
    const introCursor = await editorCursor(page);
    // Scroll the long chapter down and remember where we are.
    await withEditorView(page, (view) => {
      view.scrollDOM.scrollTop = 600;
    });
    const introScroll = await withEditorView(page, (view) => view.scrollDOM.scrollTop as number);
    expect(introScroll).toBeGreaterThan(300);

    await openFile(page, 'refs.bib');
    await placeCursor(page, 'doe2020', 3);
    const bibCursor = await editorCursor(page);
    expect(bibCursor).not.toEqual(introCursor);

    await editorTab(page, 'chapters/intro.tex').click();
    await expect(editorTab(page, 'chapters/intro.tex')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => editorCursor(page)).toEqual(introCursor);
    await expect(statusBar(page)).toContainText(`Ln ${introCursor.line}, Col ${introCursor.col}`);
    await expect.poll(() => withEditorView(page, (view) => view.scrollDOM.scrollTop as number)).toBeGreaterThan(introScroll - 80);

    await editorTab(page, 'refs.bib').click();
    await expect(editorTab(page, 'refs.bib')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => editorCursor(page)).toEqual(bibCursor);
    await expect(statusBar(page)).toContainText(`Ln ${bibCursor.line}, Col ${bibCursor.col}`);

    await editorTab(page, 'chapters/intro.tex').click();
    await expect.poll(() => editorCursor(page)).toEqual(introCursor);
  });
});

test.describe('recovery of unsaved drafts (FR-12)', () => {
  const marker = '% unsaved draft marker';

  async function typeUnsaved(page: Page, projectId: string, file: string): Promise<string> {
    await openFile(page, file);
    const firstLine = (await editorText(page)).split('\n')[0]!;
    await typeAtEndOfLine(page, firstLine, `\n${marker}`);
    await expectDirty(page, file);
    await waitForServerDraft(page, projectId, file, marker);
    return editorText(page);
  }

  test('reloading after an unsaved edit offers recovery; Restore brings the text back as unsaved, disk untouched', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    await openEditor(page, project.id);
    const typed = await typeUnsaved(page, project.id, 'main.tex');
    expect(hashTree(dir)).toEqual(before);

    await page.reload();
    const dialog = page.getByRole('dialog', { name: 'Unsaved changes from your previous session' });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const row = dialog.getByRole('list', { name: 'Recoverable drafts' }).getByRole('listitem').filter({ hasText: 'main.tex' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('based on the current version');

    await row.getByRole('button', { name: 'Restore' }).click();
    await expect(dialog).toBeHidden();
    await expect(editorTab(page, 'main.tex')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => editorText(page)).toBe(typed);
    expect(await editorText(page)).toContain(marker);
    await expectDirty(page, 'main.tex');
    // Restoring never writes the file.
    expect(hashTree(dir)).toEqual(before);
    expect(read(dir, 'main.tex')).not.toContain(marker);
    await expect(page.getByText(/We found unsaved changes/)).toHaveCount(0);

    // Saving is an explicit step and then persists the restored text.
    await saveActive(page);
    await expectClean(page, 'main.tex');
    expect(read(dir, 'main.tex')).toContain(marker);
  });

  test('"Later" keeps the recovery option available (banner + Review), and Restore still works afterwards', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    await openEditor(page, project.id);
    const typed = await typeUnsaved(page, project.id, 'refs.bib');

    await page.reload();
    const dialog = page.getByRole('dialog', { name: 'Unsaved changes from your previous session' });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Later' }).click();
    await expect(dialog).toBeHidden();

    // Nothing was discarded: the banner is there and the draft is still on the server.
    const banner = page.getByRole('status').filter({ hasText: 'We found unsaved changes from your previous session (1).' });
    await expect(banner).toBeVisible();
    expect((await listDrafts(page, project.id)).map((d) => d.path)).toContain('refs.bib');
    expect(hashTree(dir)).toEqual(before);

    await banner.getByRole('button', { name: 'Review' }).click();
    await expect(dialog).toBeVisible();
    // Compare (without restoring) also leaves the draft in place.
    await dialog.getByRole('button', { name: 'Compare' }).click();
    const compare = page.getByRole('dialog', { name: 'Compare “refs.bib”' });
    await expect(compare).toBeVisible();
    await expect(compare).toContainText(marker);
    await compare.getByRole('button', { name: 'Restore into editor' }).click();
    await expect(compare).toBeHidden();
    await openFile(page, 'refs.bib');
    await expect.poll(() => editorText(page)).toBe(typed);
    await expectDirty(page, 'refs.bib');
    expect(hashTree(dir)).toEqual(before);
  });

  test('a draft whose file changed on disk is flagged and compared before restoring', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openEditor(page, project.id);
    await typeUnsaved(page, project.id, 'refs.bib');
    // Leave without saving, and the file changes meanwhile.
    await page.goto('/projects');
    const external = read(dir, 'refs.bib').replace('doe2020', 'doe2020changed');
    fs.writeFileSync(path.join(dir, 'refs.bib'), external);

    // Not openEditor(): the modal recovery dialog may already hide the explorer tree (aria-hidden).
    await page.goto(`/projects/${project.id}`);
    const dialog = page.getByRole('dialog', { name: 'Unsaved changes from your previous session' });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const row = dialog.getByRole('listitem').filter({ hasText: 'refs.bib' });
    await expect(row).toContainText('the file changed since');
    // Restore on a diverged draft opens the comparison instead of silently replacing anything.
    await row.getByRole('button', { name: 'Restore' }).click();
    const compare = page.getByRole('dialog', { name: 'Compare “refs.bib”' });
    await expect(compare).toBeVisible();
    await expect(compare).toContainText('doe2020changed');
    await expect(compare).toContainText(marker);
    expect(read(dir, 'refs.bib')).toBe(external);
  });

  /* ----- crash (no lease release, no cleanup) and a restarted browser ----- */

  /** Simulates a browser crash: the lease is never released and nothing is cleaned up. */
  async function crash(context: BrowserContext): Promise<void> {
    await context.route('**/api/v1/projects/*/lease**', (route) => (route.request().method() === 'DELETE' ? route.abort() : route.fallback()));
    await context.close();
  }

  /** A fresh browser (new context = restarted browser profile); there is no sign-in step. */
  async function freshBrowser(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC' });
    const page = await context.newPage();
    await setPreferences(page);
    return { context, page };
  }

  const recoveryDialog = (page: Page) => page.getByRole('dialog', { name: 'Unsaved changes from your previous session' });
  const recoveryBanner = (page: Page) => page.getByRole('status').filter({ hasText: 'We found unsaved changes from your previous session' });

  /**
   * Opens the project after a crash. The crashed tab's lease may still be active (TTL): the
   * dialog then opens read-only, so take over explicitly and come back to the dialog.
   */
  async function openAfterCrash(page: Page, projectId: string): Promise<void> {
    await page.goto(`/projects/${projectId}`);
    const dialog = recoveryDialog(page);
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const takeover = page.getByRole('button', { name: 'Take over' });
    if (await dialog.getByText('Another tab is editing').isVisible()) {
      await dialog.getByRole('button', { name: 'Later' }).click();
      await takeover.click();
      await page.getByRole('alertdialog', { name: 'Take over editing?' }).getByRole('button', { name: 'Take over' }).click();
      await expect(takeover).toBeHidden();
      await recoveryBanner(page).getByRole('button', { name: 'Review' }).click();
      await expect(dialog).toBeVisible();
    }
  }

  test('crash → "Later" → typing in the same file never replaces the draft; Restore still offers the original text', async ({ browser }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);

    // Session 1: unsaved edit persisted as a draft, then the browser crashes.
    const first = await freshBrowser(browser);
    await openEditor(first.page, project.id);
    const typed = await typeUnsaved(first.page, project.id, 'main.tex');
    const [original] = await listDrafts(first.page, project.id, 'main.tex');
    await crash(first.context);

    // Session 2: recovery dialog → "Later"; open main.tex from disk and type.
    const { context, page } = await freshBrowser(browser);
    try {
      await openAfterCrash(page, project.id);
      const dialog = recoveryDialog(page);
      await expect(dialog.getByRole('listitem').filter({ hasText: 'main.tex' })).toBeVisible();
      await dialog.getByRole('button', { name: 'Later' }).click();
      await expect(dialog).toBeHidden();
      await openFile(page, 'main.tex');
      expect(await editorText(page)).not.toContain(marker);
      await typeAtEndOfLine(page, (await editorText(page)).split('\n')[0]!, ' % typed after Later');
      await expectDirty(page, 'main.tex');

      // The draft is refused (another session's draft is pending): the tab says so, the banner
      // explains where the new edits are kept, and the server still holds the original draft.
      await expect(editorTab(page, 'main.tex').locator('[data-recovery-pending]')).toBeVisible({ timeout: 20_000 });
      await expect(recoveryBanner(page)).toContainText('Your new edits to “main.tex” are kept in this browser');
      const [still] = await listDrafts(page, project.id, 'main.tex');
      expect(still).toMatchObject({ generation: original!.generation, text: original!.text });
      expect(hashTree(dir)).toEqual(before);

      // Reload: Restore still offers the ORIGINAL text (the later edits are offered separately).
      await page.reload();
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      const rows = dialog.getByRole('listitem').filter({ hasText: 'main.tex' });
      await expect(rows).toHaveCount(2);
      const serverRow = dialog.locator('li[data-draft-source="server"]').filter({ hasText: 'main.tex' });
      await expect(dialog.locator('li[data-draft-source="local"]').filter({ hasText: 'main.tex' })).toBeVisible();
      await serverRow.getByRole('button', { name: 'Restore' }).click();
      await expect(serverRow).toHaveCount(0);
      await expect.poll(() => editorText(page)).toBe(typed);
      expect(await editorText(page)).not.toContain('% typed after Later');
      await expectDirty(page, 'main.tex');
      // The restored text now is this session's draft (it superseded exactly that draft).
      await expect
        .poll(async () => {
          const [d] = await listDrafts(page, project.id, 'main.tex');
          return d && d.generation !== original!.generation ? d.text : null;
        }, { timeout: 20_000 })
        .toBe(original!.text);
      await expect(editorTab(page, 'main.tex').locator('[data-recovery-pending]')).toHaveCount(0);
      expect(hashTree(dir)).toEqual(before);
    } finally {
      await context.close();
    }
  });

  test('a draft survives a browser crash and an API restart and is restored from the recovery dialog', async ({ browser }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    const first = await freshBrowser(browser);
    await openEditor(first.page, project.id);
    const typed = await typeUnsaved(first.page, project.id, 'refs.bib');
    await crash(first.context);

    await restartApi();

    const { context, page } = await freshBrowser(browser);
    try {
      await openAfterCrash(page, project.id);
      const row = recoveryDialog(page).getByRole('listitem').filter({ hasText: 'refs.bib' });
      await expect(row).toContainText('based on the current version');
      // Compare with disk first, then restore from the comparison.
      await row.getByRole('button', { name: 'Compare' }).click();
      const compare = page.getByRole('dialog', { name: 'Compare “refs.bib”' });
      await expect(compare).toContainText(marker);
      await compare.getByRole('button', { name: 'Restore into editor' }).click();
      await expect(compare).toBeHidden();
      await expect(editorTab(page, 'refs.bib')).toHaveAttribute('aria-selected', 'true');
      await expect.poll(() => editorText(page)).toBe(typed);
      await expectDirty(page, 'refs.bib');
      expect(hashTree(dir)).toEqual(before);
    } finally {
      await context.close();
    }
  });
});

test.describe('automatic saving and editing keys', () => {
  test('off: nothing is written; on (from the ⋯ panel): typing is saved by itself, and building does not ask', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    await openEditor(page, project.id);
    await openFile(page, 'main.tex');
    await typeAtEndOfLine(page, '\\date{}', '\n% first');
    await expectDirty(page, 'main.tex');
    await page.waitForTimeout(2000);
    expect(read(dir, 'main.tex')).not.toContain('% first');

    // Turning it on saves what was pending.
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('switch', { name: 'Save automatically' }).click();
    await expect.poll(() => read(dir, 'main.tex')).toContain('% first');
    await expectClean(page, 'main.tex');
    await page.keyboard.press('Escape');

    await typeAtEndOfLine(page, '% first', ' second');
    await expect.poll(() => read(dir, 'main.tex')).toContain('% first second');
    await expectClean(page, 'main.tex');

    await typeAtEndOfLine(page, '% first second', ' third');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => read(dir, 'main.tex')).toContain('% first second third');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });

  test('⌘⌫ deletes the line, ⌘⇧B toggles bold, and the shortcuts dialog lists them', async ({ page }) => {
    test.skip(process.platform !== 'darwin', 'macOS keys');
    const { project, dir } = await fixtureProject('thesis');
    const original = read(dir, 'main.tex');
    await openEditor(page, project.id);
    await openFile(page, 'main.tex');
    await placeCursor(page, '\\date{}');
    await page.keyboard.press('Meta+Backspace');
    await saveActive(page);
    await expectClean(page, 'main.tex');
    expect(read(dir, 'main.tex')).toBe(original.replace('\\date{}\n', ''));

    await page.keyboard.press('Meta+z');
    await placeCursor(page, '\\date{}');
    await page.keyboard.press('Alt+Enter');
    await page.keyboard.press('Meta+Shift+b');
    await page.keyboard.type('hola');
    await saveActive(page);
    await expectClean(page, 'main.tex');
    expect(read(dir, 'main.tex')).toBe(original.replace('\\date{}\n', '\\date{}\n\\textbf{hola}\n'));
    await page.keyboard.press('Meta+Shift+b');
    await saveActive(page);
    await expectClean(page, 'main.tex');
    expect(read(dir, 'main.tex')).toBe(original.replace('\\date{}\n', '\\date{}\nhola\n'));

    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('button', { name: 'Keyboard shortcuts' }).click();
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog.getByText('Delete line', { exact: true })).toBeVisible();
    await expect(dialog.getByText('⌘⌫', { exact: true })).toBeVisible();
  });
});
