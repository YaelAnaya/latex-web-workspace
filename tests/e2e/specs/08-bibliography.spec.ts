/**
 * Bibliography panel (FR-11).
 *
 * PRD acceptance evidence:
 *  - FR-11: "The bibliography panel lists the entries of the project's .bib files (key, author,
 *    title, year) with search; a new entry (validated, escaped, unique key) is appended to the
 *    .bib BUFFER without reserialising the rest of the file; a citation command can be inserted
 *    at the cursor of the active .tex file; after saving, the build resolves the citations."
 */
import type { Locator, Page } from '@playwright/test';
import { api, fixtureProject, getDocument, startBuild, waitForBuild } from '../support/api';
import { editorContent, editorText, expect, expectClean, expectDirty, mod, openFile, openWorkspace, placeCursor, selectActivity, test } from '../support/fixtures';

const BIB = 'refs.bib';
const INTRO = 'chapters/intro.tex';

function entries(page: Page): Locator {
  return page.getByRole('list', { name: 'Bibliography entries' }).getByRole('listitem');
}

function entry(page: Page, key: string): Locator {
  return entries(page).filter({ hasText: key });
}

async function openNewEntryDialog(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New entry', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New entry' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('bibliography panel (FR-11)', () => {
  test('lists the three refs.bib entries with key/author/title/year and search filters', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await selectActivity(page, 'Bibliography');

    await expect(entries(page)).toHaveCount(3);
    await expect(page.getByText('3 entries')).toBeVisible();

    const knuth = entry(page, 'knuth1984');
    await expect(knuth).toContainText('Donald E. Knuth');
    await expect(knuth).toContainText('1984');
    await expect(knuth).toContainText('TeX');
    await expect(knuth).toContainText('book');

    const doe = entry(page, 'doe2020');
    await expect(doe).toContainText('article');
    await expect(doe).toContainText('Métodos de prueba para editores');
    await expect(doe).toContainText('Jane Doe');
    await expect(doe).toContainText('2020');

    const lamport = entry(page, 'lamport1994');
    await expect(lamport).toContainText('Leslie Lamport');
    await expect(lamport).toContainText('1994');

    const search = page.getByRole('searchbox', { name: 'Search references' });
    await search.fill('lamport');
    await expect(entries(page)).toHaveCount(1);
    await expect(entries(page).first()).toContainText('lamport1994');
    await search.fill('2020');
    await expect(entries(page)).toHaveCount(1);
    await expect(entries(page).first()).toContainText('doe2020');
    await search.fill('métodos');
    await expect(entries(page)).toHaveCount(1);
    await search.fill('zzz-no-such-entry');
    await expect(page.getByText('No results')).toBeVisible();
    await search.fill('');
    await expect(entries(page)).toHaveCount(3);
  });

  test('new entries are appended to the refs.bib buffer (escaped, duplicate rejected), cited, saved and built', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    const originalBib = (await getDocument(project.id, BIB)).text;
    await openWorkspace(page, project.id);
    await selectActivity(page, 'Bibliography');
    await expect(entries(page)).toHaveCount(3);

    /* --- article with a value that must be escaped --- */
    let dialog = await openNewEntryDialog(page);
    await dialog.getByRole('textbox', { name: /^Key/ }).fill('knuth1984'); // duplicate
    await dialog.getByRole('button', { name: 'Add entry' }).click();
    await expect(dialog.getByText('An entry with this key already exists.')).toBeVisible();
    // Nothing was written anywhere.
    await expect(page.locator('[role="tab"][data-path="refs.bib"]')).toHaveCount(0);

    await dialog.getByRole('textbox', { name: /^Key/ }).fill('smith2021');
    await expect(dialog.getByText('An entry with this key already exists.')).toBeHidden();
    await dialog.getByRole('textbox', { name: /^Authors/ }).fill('Alice Smith and Bob Jones');
    await dialog.getByRole('textbox', { name: /^Title/ }).fill('Fast & Furious Editors: 100% Coverage');
    await dialog.getByRole('textbox', { name: /^Journal/ }).fill('Journal of E2E');
    await dialog.getByRole('textbox', { name: /^Year/ }).fill('2021');
    await expect(dialog.getByLabel('Preview')).toContainText('@article{smith2021,');
    await expect(dialog.getByLabel('Preview')).toContainText('Fast \\& Furious Editors: 100\\% Coverage');
    await dialog.getByRole('button', { name: 'Add entry' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Entry “smith2021” added to refs.bib (unsaved).')).toBeVisible();

    // The buffer (not the disk) has the entry; everything before it is byte-identical.
    await expect(page.locator('[role="tab"][data-path="refs.bib"]')).toHaveAttribute('aria-selected', 'true');
    await expectDirty(page, BIB);
    let bib = await editorText(page);
    expect(bib.startsWith(originalBib)).toBe(true);
    const appended = bib.slice(originalBib.length);
    expect(appended).toContain('@article{smith2021,');
    expect(appended).toContain('Fast \\& Furious Editors: 100\\% Coverage');
    expect(appended).toContain('author');
    expect(bib).toContain('% Fixture bibliography: keep comments and unknown fields intact.');
    expect(bib).toContain('x-custom  = {unknown field preserved},');
    expect((await getDocument(project.id, BIB)).text).toBe(originalBib);
    // The panel shows the new (unsaved) entry live.
    await expect(entry(page, 'smith2021')).toContainText('unsaved');
    await expect(entries(page)).toHaveCount(4);

    /* --- a book entry --- */
    dialog = await openNewEntryDialog(page);
    await dialog.getByLabel('Type', { exact: true }).selectOption('book');
    await dialog.getByRole('textbox', { name: /^Key/ }).fill('Smith2022:Book');
    await dialog.getByRole('textbox', { name: /^Authors/ }).fill('Carol Smith');
    await dialog.getByRole('textbox', { name: /^Title/ }).fill('A Book About Builds');
    await dialog.getByRole('textbox', { name: /^Publisher/ }).fill('Example Press');
    await dialog.getByRole('textbox', { name: /^Year/ }).fill('2022');
    await dialog.getByRole('button', { name: 'Add entry' }).click();
    await expect(dialog).toBeHidden();
    await expect(entries(page)).toHaveCount(5);
    bib = await editorText(page);
    expect(bib.startsWith(originalBib)).toBe(true);
    expect(bib).toContain('@book{Smith2022:Book,');
    expect(bib.indexOf('@article{smith2021,')).toBeLessThan(bib.indexOf('@book{Smith2022:Book,'));

    // Duplicate against a live (unsaved) entry is rejected too, case-insensitively.
    dialog = await openNewEntryDialog(page);
    await dialog.getByRole('textbox', { name: /^Key/ }).fill('SMITH2021');
    await expect(dialog.getByText('An entry with this key already exists.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();

    /* --- cite from the panel into intro.tex --- */
    await selectActivity(page, 'Explorer');
    await openFile(page, INTRO);
    await placeCursor(page, 'Este documento es un fixture', 0);
    await selectActivity(page, 'Bibliography');
    // Row hover reveals \citep / \citet (the row click itself inserts \cite).
    await entry(page, 'smith2021').hover();
    await entry(page, 'smith2021').getByRole('button', { name: 'Insert \\citep{smith2021}' }).click();
    await expect(page.getByText('Inserted \\citep{smith2021}')).toBeVisible();
    await expect.poll(() => editorText(page)).toContain('\\citep{smith2021}Este documento es un fixture');
    await expectDirty(page, INTRO);

    await entry(page, 'Smith2022:Book').hover();
    await entry(page, 'Smith2022:Book').getByRole('button', { name: 'Insert \\citep{Smith2022:Book}' }).click();
    await expect.poll(() => editorText(page)).toContain('\\citep{Smith2022:Book}');

    /* --- save all, then the build resolves every citation --- */
    // Save all (the editor keymap; the window-level fallback uses navigator.userAgentData, which
    // Playwright's UA emulation reports as Windows while CodeMirror reads navigator.platform).
    // Uppercase "S": Playwright sends `key` verbatim, and a real Shift+S yields "S". With "s",
    // CodeMirror (outside macOS, which falls back to keyCode) matches Mod-s first: save, not save all.
    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+Shift+S`);
    await expectClean(page, INTRO);
    await expectClean(page, BIB);
    const savedBib = (await getDocument(project.id, BIB)).text;
    expect(savedBib).toBe(bib);
    expect((await getDocument(project.id, INTRO)).text).toContain('\\citep{smith2021}');

    const build = await startBuild(project.id);
    const done = await waitForBuild(project.id, build.id, 110_000);
    expect(done.status, JSON.stringify(done)).toBe('succeeded');

    const diagnostics = await api<{ items: { severity: string; message: string; source: string; raw?: string }[] }>(
      'GET',
      `/projects/${project.id}/diagnostics?source=build&buildId=${build.id}`,
    );
    const cites = diagnostics.items.filter((d) => /undefined|citation|not found|empty \\thebibliography/i.test(`${d.message} ${d.raw ?? ''}`));
    expect(cites, JSON.stringify(diagnostics.items)).toEqual([]);
    expect(diagnostics.items.filter((d) => d.severity === 'error')).toEqual([]);

    const log = await api<{ text: string; eof: boolean }>('GET', `/projects/${project.id}/builds/${build.id}/logs?offset=0&limit=1048576`);
    const logText = log.text;
    expect(logText.length).toBeGreaterThan(0);
    expect(logText).toMatch(/Output written on/);
    // latexmk reruns until stable: only the LAST pdflatex pass must be free of undefined citations
    // (the first pass legitimately warns before bibtex has produced the .bbl).
    const lastPass = logText.split("Running 'pdflatex").pop() ?? '';
    expect(lastPass).not.toMatch(/Citation `[^']+' on page \d+ undefined/);
    expect(lastPass).not.toMatch(/There were undefined citations/);
    expect(lastPass).not.toMatch(/Warning--I didn't find a database entry/);
    expect(logText).not.toMatch(/Warning--I didn't find a database entry/);
  });
});
