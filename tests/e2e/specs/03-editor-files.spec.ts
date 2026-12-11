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
import type { Page } from '@playwright/test';
import { copyFixture, fixtureProject, registerProject, uniqueName } from '../support/api';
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
  openWorkspace,
  placeCursor,
  saveActive,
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

/** Drafts are a browser-editor-only API: read them with the page's own session. */
async function listDrafts(page: Page, projectId: string, file?: string): Promise<Draft[]> {
  const res = await page.request.get(`/api/v1/projects/${projectId}/drafts${file ? `?path=${encodeURIComponent(file)}` : ''}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { items: Draft[] }).items;
}

async function waitForServerDraft(page: Page, projectId: string, file: string, contains: string): Promise<void> {
  await expect
    .poll(async () => (await listDrafts(page, projectId, file))[0]?.text ?? null, { timeout: 20_000, message: 'draft persisted on the server' })
    .toContain(contains);
}

test.describe('save without collateral changes (FR-01, FR-02)', () => {
  test('editing main.tex and saving with Mod+S changes only that file, byte for byte', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    const original = read(dir, 'main.tex');

    await openWorkspace(page, project.id);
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

  test('a UTF-8 BOM + CRLF + Unicode + comments file keeps its bytes except the edited line', async ({ loggedIn: page }) => {
    const name = uniqueName('crlf');
    const dir = copyFixture('thesis', name);
    const lines = ['% comentário: café, niño ñandú', '\\section{Año nuevo}', 'La Straße 😀 mide 100\\% más. % otro comentario', 'Línea intacta ß é ñ', '% fin'];
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    fs.writeFileSync(path.join(dir, 'notes.tex'), Buffer.concat([bom, Buffer.from(lines.join('\r\n') + '\r\n', 'utf8')]));
    const project = await registerProject(name, { settings: { autoBuild: false } });
    const before = hashTree(dir);

    await openWorkspace(page, project.id);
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
  test('a clean tab is reloaded automatically and the user is told', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);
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

  test('a dirty tab shows the conflict banner; Compare then "Reload from disk" takes the disk version', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);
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

  test('"Keep mine" keeps the buffer and a later save overwrites the external change deliberately', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);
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
  test('create, rename and delete a file through the explorer, verified on disk', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);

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

  test('deleting a file with unsaved changes is blocked until the buffer is resolved', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);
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

  test('renaming a file with unsaved changes never loses the buffer or the saved bytes', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const original = read(dir, 'chapters/method.tex');
    await openWorkspace(page, project.id);
    await openFile(page, 'chapters/method.tex');
    const firstLine = original.split('\n')[0]!;
    await typeAtEndOfLine(page, firstLine, ' % wip');
    await expectDirty(page, 'chapters/method.tex');

    await treeItem(page, 'chapters/method.tex').focus();
    await page.keyboard.press('F2');
    const rename = page.getByRole('dialog', { name: 'Rename “method.tex”' });
    await rename.getByLabel('Path').fill('chapters/approach.tex');
    await rename.getByRole('button', { name: 'Rename' }).click();

    // The disk keeps the last saved bytes under the new name ...
    await expect.poll(() => fs.existsSync(path.join(dir, 'chapters', 'approach.tex'))).toBe(true);
    expect(read(dir, 'chapters/approach.tex')).toBe(original);
    expect(fs.existsSync(path.join(dir, 'chapters', 'method.tex'))).toBe(false);
    // ... and the unsaved edit is still in the (renamed) tab, still unsaved.
    await expect(editorTab(page, 'chapters/approach.tex')).toBeVisible();
    await expectDirty(page, 'chapters/approach.tex');
    expect(await editorText(page)).toContain(`${firstLine} % wip`);

    await saveActive(page);
    await expectClean(page, 'chapters/approach.tex');
    expect(read(dir, 'chapters/approach.tex')).toBe(original.replace(firstLine, `${firstLine} % wip`));
    expect(fs.existsSync(path.join(dir, 'chapters', 'method.tex'))).toBe(false);
  });
});

test.describe('editor behaviour (FR-02)', () => {
  test('search & replace replaces every match and a single undo restores the original text', async ({ loggedIn: page }) => {
    const { project } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);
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
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect.poll(() => editorText(page)).toBe(original.replaceAll('\\section{', '\\subsection{'));
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => editorText(page)).toBe(original);
  });

  test('tabs keep their cursor position and scroll when switching back and forth', async ({ loggedIn: page }) => {
    const { project } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);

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

  test('reloading after an unsaved edit offers recovery; Restore brings the text back as unsaved, disk untouched', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    await openWorkspace(page, project.id);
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

  test('"Later" keeps the recovery option available (banner + Review), and Restore still works afterwards', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = hashTree(dir);
    await openWorkspace(page, project.id);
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

  test('a draft whose file changed on disk is flagged and compared before restoring', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis');
    await openWorkspace(page, project.id);
    await typeUnsaved(page, project.id, 'refs.bib');
    // Leave without saving, and the file changes meanwhile.
    await page.goto('/projects');
    const external = read(dir, 'refs.bib').replace('doe2020', 'doe2020changed');
    fs.writeFileSync(path.join(dir, 'refs.bib'), external);

    // Not openWorkspace(): the modal recovery dialog may already hide the explorer tree (aria-hidden).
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
});
