/**
 * Bibliography panel (FR-11).
 *
 * PRD acceptance evidence:
 *  - FR-11: "The bibliography panel lists the entries of the project's .bib files (key, author,
 *    title, year) with search; a new entry (validated, escaped, unique key) is registered in the
 *    library and used in the project, never written to a project .bib; a citation command can be
 *    inserted at the cursor of the active .tex file; after saving, the build resolves the citations."
 *  - ADR-0010: "Move to the library" imports the project's own entries, uses them and takes them
 *    out of the .bib buffers as undoable, unsaved edits.
 */
import type { Locator, Page } from '@playwright/test';
import { api, clearLibrary, fixtureProject, getDocument, startBuild, waitForBuild } from '../support/api';
import { editorContent, editorTab, editorText, expect, expectClean, expectDirty, mod, openFile, openEditor, placeCursor, selectActivity, test } from '../support/fixtures';

const BIB = 'refs.bib';
const MAIN = 'main.tex';
const LIBRARY_FILE = 'pliego.bib';
const INTRO = 'chapters/intro.tex';

/** The "Library" tab of the reference panel. */
function libraryTab(page: Page): Locator {
  return page.getByRole('tab', { name: /^Library/ });
}

/** The library references the project uses. */
function used(page: Page): Locator {
  return page.getByRole('list', { name: 'Library references in this project' }).getByRole('listitem');
}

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
    await openEditor(page, project.id);
    await selectActivity(page, 'Bibliography');

    await expect(entries(page)).toHaveCount(3);
    await expect(page.getByText('3 entries', { exact: true })).toBeVisible();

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

  test('a new entry is registered in the library and used in the project (no .bib is written), cited, saved and built', async ({ page }) => {
    await clearLibrary();
    const { project } = await fixtureProject('thesis', { trusted: true });
    const originalBib = (await getDocument(project.id, BIB)).text;
    await openEditor(page, project.id);
    await selectActivity(page, 'Bibliography');
    await expect(entries(page)).toHaveCount(3);

    /* --- article with a value that must be escaped --- */
    let dialog = await openNewEntryDialog(page);
    await dialog.getByRole('textbox', { name: /^Key/ }).fill('knuth1984'); // the project has it
    await dialog.getByRole('button', { name: 'Add entry' }).click();
    await expect(dialog.getByText('An entry with this key already exists.')).toBeVisible();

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
    await expect(page.getByText('“smith2021” added to the library and to the project.')).toBeVisible();

    // Pliego writes nothing to the project's own .bib: no buffer was opened, the file is as it was.
    await expect(page.locator('[role="tab"][data-path="refs.bib"]')).toHaveCount(0);
    expect((await getDocument(project.id, BIB)).text).toBe(originalBib);
    // The reference is in the library, in use here (the panel moved to that tab) and in the generated pliego.bib.
    await expect(libraryTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(used(page)).toHaveCount(1);
    await expect.poll(async () => (await getDocument(project.id, LIBRARY_FILE)).text).toContain('@article{smith2021,');
    expect((await getDocument(project.id, LIBRARY_FILE)).text).toContain('Fast \\& Furious Editors: 100\\% Coverage');

    /* --- a book entry, written by hand from "Add from library" --- */
    await page.getByRole('button', { name: 'Add from library', exact: true }).first().click();
    await page.getByRole('button', { name: 'Write the entry by hand' }).click();
    dialog = page.getByRole('dialog', { name: 'New entry' });
    await dialog.getByLabel('Type', { exact: true }).selectOption('book');
    // A key the project now has through pliego.bib is rejected too, case-insensitively.
    await dialog.getByRole('textbox', { name: /^Key/ }).fill('SMITH2021');
    await expect(dialog.getByText('An entry with this key already exists.')).toBeVisible();
    await dialog.getByRole('textbox', { name: /^Key/ }).fill('Smith2022:Book');
    await dialog.getByRole('textbox', { name: /^Authors/ }).fill('Carol Smith');
    await dialog.getByRole('textbox', { name: /^Title/ }).fill('A Book About Builds');
    await dialog.getByRole('textbox', { name: /^Publisher/ }).fill('Example Press');
    await dialog.getByRole('textbox', { name: /^Year/ }).fill('2022');
    await dialog.getByRole('button', { name: 'Add entry' }).click();
    await expect(dialog).toBeHidden();
    await expect(used(page)).toHaveCount(2);

    /* --- the root file must load pliego.bib: one undoable edit --- */
    await page.getByRole('button', { name: /^Add \\bibliography\{refs,pliego\}/ }).click();
    await expect(editorTab(page, MAIN)).toHaveAttribute('aria-selected', 'true');
    await expectDirty(page, MAIN);

    /* --- cite from the Library tab into intro.tex --- */
    await selectActivity(page, 'Explorer');
    await openFile(page, INTRO);
    await placeCursor(page, 'Este documento es un fixture', 0);
    await selectActivity(page, 'Bibliography');
    await libraryTab(page).click();
    // Row hover reveals \citep / \citet (the row click itself inserts \cite).
    const smith = used(page).filter({ hasText: 'smith2021' });
    await smith.hover();
    await smith.getByRole('button', { name: 'Insert \\citep{smith2021}' }).click();
    await expect(page.getByText('Inserted \\citep{smith2021}')).toBeVisible();
    await expect.poll(() => editorText(page)).toContain('\\citep{smith2021}Este documento es un fixture');
    await expectDirty(page, INTRO);

    const book = used(page).filter({ hasText: 'Smith2022:Book' });
    await book.hover();
    await book.getByRole('button', { name: 'Insert \\citep{Smith2022:Book}' }).click();
    await expect.poll(() => editorText(page)).toContain('\\citep{Smith2022:Book}');

    /* --- save all, then the build resolves every citation --- */
    // Save all (the editor keymap; the window-level fallback uses navigator.userAgentData, which
    // Playwright's UA emulation reports as Windows while CodeMirror reads navigator.platform).
    // Uppercase "S": Playwright sends `key` verbatim, and a real Shift+S yields "S". With "s",
    // CodeMirror (outside macOS, which falls back to keyCode) matches Mod-s first: save, not save all.
    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+Shift+S`);
    await expectClean(page, INTRO);
    await expectClean(page, MAIN);
    expect((await getDocument(project.id, BIB)).text).toBe(originalBib);
    expect((await getDocument(project.id, INTRO)).text).toContain('\\citep{smith2021}');
    expect((await getDocument(project.id, MAIN)).text).toContain('\\bibliography{refs,pliego}');

    await expectCitationsResolved(project.id);
  });

  test('“Move to the library” takes the project entries to the library and out of refs.bib; the build still resolves them', async ({ page }) => {
    await clearLibrary();
    const { project } = await fixtureProject('thesis', { trusted: true });
    const originalBib = (await getDocument(project.id, BIB)).text;
    await openEditor(page, project.id);
    await selectActivity(page, 'Bibliography');
    await expect(entries(page)).toHaveCount(3);

    await expect(page.getByText('3 entries live in .bib files of the project, outside the library.')).toBeVisible();
    await page.getByRole('button', { name: 'Move to the library' }).click();
    const dialog = page.getByRole('dialog', { name: 'Move the project’s references to the library' });
    await expect(dialog.getByText('3 new')).toBeVisible();
    // Reviewing changes nothing.
    expect((await api<{ total: number }>('GET', '/library/references')).total).toBe(0);
    await expect(page.locator('[role="tab"][data-path="refs.bib"]')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Move 3 references' }).click();
    const done = page.getByRole('dialog', { name: 'References moved' });
    await expect(done).toContainText('3 references are now in the library and in use in this project.');
    await expect(done).toContainText('Save refs.bib, main.tex to apply the change');
    await done.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(done).toBeHidden();

    // The library has them, the project uses them (the panel moved to that tab) and pliego.bib is generated.
    expect((await api<{ total: number }>('GET', '/library/references')).total).toBe(3);
    await expect(libraryTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(used(page)).toHaveCount(3);
    const generated = (await getDocument(project.id, LIBRARY_FILE)).text;
    for (const key of ['knuth1984', 'lamport1994', 'doe2020']) expect(generated).toContain(`{${key},`);
    expect(generated).toContain('unknown field preserved');

    // The project's files are edited in the editor only: unsaved, and the disk is as it was.
    await expectDirty(page, BIB);
    await expectDirty(page, MAIN);
    expect((await getDocument(project.id, BIB)).text).toBe(originalBib);

    await editorContent(page).focus();
    await page.keyboard.press(`${mod}+Shift+S`);
    await expectClean(page, BIB);
    await expectClean(page, MAIN);
    // Only the comment stays in refs.bib; the root file loads both.
    expect((await getDocument(project.id, BIB)).text).toBe('% Fixture bibliography: keep comments and unknown fields intact.\n');
    expect((await getDocument(project.id, MAIN)).text).toContain('\\bibliography{refs,pliego}');

    await expectCitationsResolved(project.id);
  });
});

/** Builds the project and checks that the last pass left no citation undefined. */
async function expectCitationsResolved(projectId: string): Promise<void> {
  const build = await startBuild(projectId);
  const done = await waitForBuild(projectId, build.id, 110_000);
  expect(done.status, JSON.stringify(done)).toBe('succeeded');

  const diagnostics = await api<{ items: { severity: string; message: string; source: string; raw?: string }[] }>(
    'GET',
    `/projects/${projectId}/diagnostics?source=build&buildId=${build.id}`,
  );
  const cites = diagnostics.items.filter((d) => /undefined|citation|not found|empty \\thebibliography/i.test(`${d.message} ${d.raw ?? ''}`));
  expect(cites, JSON.stringify(diagnostics.items)).toEqual([]);
  expect(diagnostics.items.filter((d) => d.severity === 'error')).toEqual([]);

  const log = await api<{ text: string; eof: boolean }>('GET', `/projects/${projectId}/builds/${build.id}/logs?offset=0&limit=1048576`);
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
}
