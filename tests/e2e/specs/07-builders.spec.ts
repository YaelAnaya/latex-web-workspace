/**
 * Visual builders (FR-13 equation editor, FR-15 table builder).
 *
 * PRD acceptance evidence:
 *  - FR-13: "The equation editor (MathLive, lazy-loaded) builds LaTeX visually; the generated
 *    code is inserted at the cursor as ONE undo step; Cancel leaves the document untouched."
 *  - FR-15: "The table builder generates escaped, compilable tabular code (booktabs when
 *    available, with a warning when the package is missing); insertion is ONE undo step."
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { copyFixture, getDocument, registerProject, startBuild, uniqueName, fixtureProject, waitForBuild, api } from '../support/api';
import { editorText, expect, expectClean, expectDirty, mod, openFile, openWorkspace, placeCursor, saveActive, test, withEditorView } from '../support/fixtures';

const INTRO = 'chapters/intro.tex';
/** Empty line between the first paragraph and \subsection{Motivación} in chapters/intro.tex. */
const BLANK_LINE_NEEDLE = '\n\n\\subsection{Motivación}';

async function openBuilder(page: Page, item: 'Equation…' | 'Table…'): Promise<Locator> {
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
  const dialog = page.getByRole('dialog', { name: item === 'Equation…' ? 'Insert equation' : 'Insert table' });
  await expect(dialog).toBeVisible();
  return dialog;
}

function mathField(dialog: Locator): Locator {
  return dialog.locator('math-field[aria-label="Formula"]');
}

function output(dialog: Locator, label: string): Locator {
  return dialog.getByLabel(label, { exact: true });
}

async function placeOnBlankLine(page: Page): Promise<number> {
  await placeCursor(page, BLANK_LINE_NEEDLE, 1);
  return withEditorView(page, (view) => view.state.selection.main.head as number);
}

test.describe('equation builder (FR-13)', () => {
  test('MathLive loads lazily; palette fraction + keyboard produce \\frac{..}{..}; display insert is one undo step', async ({ page }) => {
    const mathliveRequests: string[] = [];
    page.on('request', (req) => {
      if (/mathlive/i.test(req.url())) mathliveRequests.push(req.url());
    });
    const fontResponses: { url: string; status: number }[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/mathlive/fonts/')) fontResponses.push({ url: res.url(), status: res.status() });
    });
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, INTRO);
    const original = await editorText(page);
    const at = await placeOnBlankLine(page);

    // Lazy: nothing from MathLive was fetched until the dialog opens.
    expect(mathliveRequests, 'MathLive must not load with the workspace').toEqual([]);

    const dialog = await openBuilder(page, 'Equation…');
    await expect(mathField(dialog)).toBeVisible();
    expect(mathliveRequests.length).toBeGreaterThan(0);
    // The math-field custom element is upgraded (it has a shadow root with the editable surface).
    await expect.poll(() => mathField(dialog).evaluate((el) => !!el.shadowRoot)).toBe(true);

    // Palette: Fraction button inserts \frac{#0}{#?}; the numerator is the first slot.
    await dialog.getByRole('button', { name: 'Fraction', exact: true }).click();
    await expect(output(dialog, 'Code to be inserted')).toContainText('\\frac');

    // Keyboard: type the numerator, move to the denominator, type it.
    await page.keyboard.type('a');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('b');
    await expect(output(dialog, 'Code to be inserted')).toContainText('\\frac{a}{b}');
    await expect(dialog.getByLabel('Formula LaTeX (advanced)')).toHaveValue('\\frac{a}{b}');

    // Math fonts come from our own origin (/mathlive/fonts), never a CDN, and load successfully.
    await expect.poll(() => fontResponses.length, { message: 'MathLive fonts requested from /mathlive/fonts' }).toBeGreaterThan(0);
    expect(fontResponses.filter((r) => r.status >= 400)).toEqual([]);

    // Display mode.
    await dialog.getByRole('radio', { name: 'Display \\[ … \\]' }).check();
    await expect(output(dialog, 'Code to be inserted')).toHaveText('\\[\n  \\frac{a}{b}\n\\]');

    await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
    await expect(dialog).toBeHidden();

    const inserted = '\\[\n  \\frac{a}{b}\n\\]';
    const expected = original.slice(0, at) + inserted + original.slice(at);
    await expect.poll(() => editorText(page)).toBe(expected);
    await expectDirty(page, INTRO);

    // Focus is back in the editor; ONE undo removes the whole formula.
    await expect(page.locator('#editor-tabpanel .cm-content')).toBeFocused();
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => editorText(page)).toBe(original);
  });

  test('pure keyboard fraction (typing "/") and a 2x2 matrix from the palette', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, INTRO);
    await placeOnBlankLine(page);

    const dialog = await openBuilder(page, 'Equation…');
    const field = mathField(dialog);
    await expect(field).toBeVisible();
    // Opening the dialog puts the caret in the formula field.
    await expect(field).toBeFocused();
    // A real click (MathLive tracks the pointer between down and up, so hold it like a person does).
    await dialog.getByLabel('Formula LaTeX (advanced)').focus();
    await field.click({ delay: 80 });
    await expect(field).toBeFocused();
    await page.keyboard.type('x/y');
    await expect(output(dialog, 'Code to be inserted')).toContainText('\\frac{x}{y}');

    // Clear and build a matrix; unfilled placeholders block the insert.
    await dialog.getByLabel('Formula LaTeX (advanced)').fill('');
    await dialog.getByRole('tab', { name: 'Matrices' }).click();
    await dialog.getByRole('button', { name: '2×2 matrix with parentheses', exact: true }).click();
    await expect(dialog.getByText('There are empty placeholders')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Insert', exact: true })).toBeDisabled();

    for (const cell of ['1', '2', '3', '4']) {
      await page.keyboard.type(cell);
      await page.keyboard.press('Tab');
    }
    const code = output(dialog, 'Code to be inserted');
    await expect(code).toContainText('\\begin{pmatrix}');
    await expect(code).toContainText('1 & 2');
    await expect(code).toContainText('3 & 4');
    await expect(dialog.getByText('There are empty placeholders')).toBeHidden();
    await expect(dialog.getByRole('button', { name: 'Insert', exact: true })).toBeEnabled();
  });

  test('Cancel leaves the document untouched (no dirty state)', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, INTRO);
    const original = await editorText(page);
    await placeOnBlankLine(page);

    // Untouched dialog: Cancel closes immediately.
    let dialog = await openBuilder(page, 'Equation…');
    await expect(mathField(dialog)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await editorText(page)).toBe(original);
    await expectClean(page, INTRO);

    // Edited dialog: Cancel asks to discard; discarding still leaves the file untouched.
    dialog = await openBuilder(page, 'Equation…');
    await dialog.getByLabel('Formula LaTeX (advanced)').fill('x^2');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard' }).click();
    await expect(dialog).toBeHidden();
    expect(await editorText(page)).toBe(original);
    await expectClean(page, INTRO);
  });

  test('dead keys and IME composition (Spanish Mac keyboard) reach the formula; the stock virtual keyboard never opens', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, INTRO);
    await placeOnBlankLine(page);
    const dialog = await openBuilder(page, 'Equation…');
    const field = mathField(dialog);
    const advanced = dialog.getByLabel('Formula LaTeX (advanced)');
    await expect(field).toBeFocused();
    const cdp = await page.context().newCDPSession(page);

    // ´ then a on a Spanish layout: keydown "Dead", a composition showing ´, then the composed á.
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Dead', code: 'Quote', windowsVirtualKeyCode: 222 });
    await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Dead', code: 'Quote', windowsVirtualKeyCode: 222 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'á', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await cdp.send('Input.insertText', { text: 'á' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await page.keyboard.type('=2');
    await expect(advanced).toHaveValue('á=2');

    // A composition abandoned with Escape leaves nothing behind and typing continues normally.
    await cdp.send('Input.imeSetComposition', { text: 'ˆ', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await page.keyboard.insertText('ñ');
    await page.keyboard.type('+1');
    await expect(advanced).toHaveValue('á=2ñ+1');

    // Back and forth between the advanced source and the visual field.
    await advanced.fill('\\alpha');
    await field.click({ delay: 80 });
    await page.keyboard.type('+x');
    await expect(advanced).toHaveValue('\\alpha+x');

    // The palette replaces MathLive's keyboard (which would mount outside the dialog's focus trap).
    expect(await page.evaluate(() => (window as { mathVirtualKeyboard?: { visible: boolean } }).mathVirtualKeyboard?.visible ?? false)).toBe(false);
    await expect(page.locator('.ML__keyboard')).toHaveCount(0);
  });
});

test.describe('table builder (FR-15)', () => {
  /** Row/column content typed into the grid and the code the builder must emit for it. */
  const CELLS = [
    ['Name & Co', '100%', '$5', '#1'],
    ['a_b', '{x}', '~', 'x^2'],
    ['back\\slash', 'plain', 'mixed_%&', 'end'],
  ];
  const EXPECTED_ROWS = [
    '\\textbf{Name \\& Co} & \\textbf{100\\%} & \\textbf{\\$5} & \\textbf{\\#1} \\\\',
    'a\\_b & \\{x\\} & \\textasciitilde{} & x\\textasciicircum{}2 \\\\',
    'back\\textbackslash{}slash & plain & mixed\\_\\%\\& & end \\\\',
  ];

  async function fillGrid(dialog: Locator): Promise<void> {
    await dialog.getByLabel('Columns', { exact: true }).fill('4');
    await expect(dialog.getByRole('grid', { name: 'Table cells' }).getByRole('row')).toHaveCount(3);
    await expect(dialog.getByLabel('Row 1, column 4', { exact: true })).toBeVisible();
    for (const [r, row] of CELLS.entries()) {
      for (const [c, text] of row.entries()) {
        await dialog.getByLabel(`Row ${r + 1}, column ${c + 1}`, { exact: true }).fill(text);
      }
    }
    await expect(dialog.getByRole('switch', { name: 'Header row' })).toBeChecked();
  }

  test('3x4 table with special characters: escaped code, one undo, redo, save, and it compiles', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, 'main.tex');
    const original = await editorText(page);
    await placeCursor(page, '\\section{Conclusiones}');
    const at = await withEditorView(page, (view) => view.state.selection.main.head as number);

    const dialog = await openBuilder(page, 'Table…');
    await fillGrid(dialog);
    // booktabs is loaded by the fixture preamble: no package warning.
    await expect(dialog.getByText('A package is missing from the preamble')).toBeHidden();

    const code = output(dialog, 'Generated code');
    for (const line of EXPECTED_ROWS) await expect(code).toContainText(line);
    await expect(code).toContainText('\\toprule');
    await expect(code).toContainText('\\midrule');
    await expect(code).toContainText('\\bottomrule');
    const generated = (await code.textContent()) ?? '';
    expect(generated).toContain('\\begin{tabular}{llll}');

    await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
    await expect(dialog).toBeHidden();

    await expect.poll(() => editorText(page)).toContain(EXPECTED_ROWS[2]);
    const withTable = await editorText(page);
    // Pure insertion at the cursor: removing the inserted span yields the original.
    const insertedLength = withTable.length - original.length;
    expect(insertedLength).toBeGreaterThan(0);
    expect(withTable.slice(0, at) + withTable.slice(at + insertedLength)).toBe(original);
    expect(withTable.slice(at, at + insertedLength)).toContain(generated);

    // ONE undo removes everything; ONE redo brings it back.
    await expect(page.locator('#editor-tabpanel .cm-content')).toBeFocused();
    await page.keyboard.press(`${mod}+z`);
    await expect.poll(() => editorText(page)).toBe(original);
    await page.keyboard.press(`${mod}+Shift+Z`);
    await expect.poll(() => editorText(page)).toBe(withTable);

    // Save, then the real toolchain compiles the generated code.
    await saveActive(page);
    await expectClean(page, 'main.tex');
    expect((await getDocument(project.id, 'main.tex')).text).toBe(withTable);
    const build = await startBuild(project.id);
    const done = await waitForBuild(project.id, build.id, 110_000);
    expect(done.status, JSON.stringify(done)).toBe('succeeded');
    const diagnostics = await api<{ items: { severity: string; message: string; source: string }[] }>(
      'GET',
      `/projects/${project.id}/diagnostics?source=build&buildId=${build.id}`,
    );
    expect(diagnostics.items.filter((d) => d.severity === 'error'), JSON.stringify(diagnostics.items)).toEqual([]);
  });

  test('missing booktabs warns (known preamble) and Cancel never alters the source', async ({ page }) => {
    // Same fixture, but the root preamble does not load booktabs.
    const name = uniqueName('thesis-nobooktabs');
    const dir = copyFixture('thesis', name);
    const mainPath = path.join(dir, 'main.tex');
    fs.writeFileSync(mainPath, fs.readFileSync(mainPath, 'utf8').replace('\\usepackage{booktabs}\n', ''));
    const project = await registerProject(name, { trusted: true, settings: { autoBuild: false } });
    await openWorkspace(page, project.id);
    await openFile(page, 'main.tex');
    const original = await editorText(page);
    await placeCursor(page, '\\section{Conclusiones}');

    const dialog = await openBuilder(page, 'Table…');
    // Without booktabs the builder starts with \hline borders and no warning.
    await expect(dialog.getByText('A package is missing from the preamble')).toBeHidden();
    await dialog.getByRole('radio', { name: 'Professional (booktabs)' }).check();
    await expect(dialog.getByText('A package is missing from the preamble')).toBeVisible();
    await expect(dialog.getByText('\\usepackage{booktabs}', { exact: true })).toBeVisible();

    // Back to a border that needs no package: the warning goes away.
    await dialog.getByRole('radio', { name: 'No borders' }).check();
    await expect(dialog.getByText('A package is missing from the preamble')).toBeHidden();

    // Edit something, Cancel + Discard: buffer and file are untouched.
    await dialog.getByLabel('Row 1, column 1', { exact: true }).fill('x');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard' }).click();
    await expect(dialog).toBeHidden();
    expect(await editorText(page)).toBe(original);
    await expectClean(page, 'main.tex');
    expect((await getDocument(project.id, 'main.tex')).text).toBe(original);
  });

  test('in a file without \\documentclass the builder says the preamble cannot be checked', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, INTRO);
    await placeOnBlankLine(page);
    const dialog = await openBuilder(page, 'Table…');
    await dialog.getByRole('radio', { name: 'Professional (booktabs)' }).check();
    await expect(dialog.getByText('The preamble could not be checked')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard' }).click();
    await expect(dialog).toBeHidden();
  });
});
