import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { registerProject, uniqueName, workspaceDir } from '../support/api';
import { expect, openEditor, openFile, test } from '../support/fixtures';

/** ADR-0017 and ADR-0018: the reader with its notes, the matrix, the gaps and the citation card, against the real API. */

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function send(page: Page, method: 'POST' | 'PUT', url: string, data: unknown) {
  const res = await page.request.fetch(url, { method, headers: JSON_HEADERS, data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { id: string };
}

async function pdf(page: Page, pages: string[]) {
  const scratch = await page.context().newPage();
  await scratch.setContent(pages.map((text) => `<p style="page-break-after:always;font-size:24px">${text}</p>`).join(''));
  const bytes = await scratch.pdf();
  await scratch.close();
  return bytes;
}

async function selectText(page: Page, text: string) {
  const span = page.locator('.pdf-text-layer span').filter({ hasText: text }).first();
  await expect(span).toBeVisible();
  const box = (await span.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('a paper is read, annotated, compared and cited', async ({ page }) => {
  await page.goto('/library');
  const ref = await send(page, 'POST', '/api/v1/library/references', { bibtex: '@article{read2024, title = {Reading in the Test}, author = {Doe, Jane}, year = 2024, journal = {J}}' });
  const upload = async (pages: string[]) => {
    await page.goto(`/library/${ref.id}/read`);
    await page.locator('input[type=file]').setInputFiles({ name: 'read2024.pdf', mimeType: 'application/pdf', buffer: await pdf(page, pages) });
  };

  await upload(['First page of the paper', 'The model runs in three milliseconds', 'The end']);
  await expect(page.getByRole('group', { name: 'Page 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Next page' }).click();
  await selectText(page, 'three milliseconds');
  await page.getByRole('toolbar', { name: 'Highlight' }).getByRole('button', { name: 'Green' }).click();
  const notes = page.getByRole('complementary', { name: 'Notes' });
  await expect(notes.getByText('The model runs in three milliseconds')).toBeVisible();
  await expect(notes.getByRole('textbox', { name: 'Note on page 2' })).toBeFocused();
  await page.keyboard.type('Compare with the phone');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('.pdf-mark[data-color=green]').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('reader.png') });

  // It reopens on the last page, with the highlight and the note.
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Go to page' })).toHaveValue('2');
  await expect(page.locator('.pdf-mark').first()).toBeVisible();
  await expect(notes.getByRole('textbox', { name: 'Note on page 2' })).toHaveValue('Compare with the phone');

  // Another copy has the passage on another page: the note says so and finds it.
  const removed = await page.request.delete(`/api/v1/library/references/${ref.id}/file`, { headers: JSON_HEADERS });
  expect(removed.ok()).toBe(true);
  await upload(['Cover', 'First page of the paper', 'The model runs in three milliseconds']);
  await expect(notes.getByText('This PDF does not have that text on the page.')).toBeVisible();
  await notes.getByRole('button', { name: 'Look in the others' }).click();
  await expect(notes.getByRole('button', { name: 'Page 3', exact: true })).toBeVisible();
  await expect(page.locator('.pdf-mark').first()).toBeVisible();

  // What an agent would propose, decided by a person.
  const name = uniqueName('reading');
  fs.mkdirSync(path.join(workspaceDir(), name));
  fs.writeFileSync(path.join(workspaceDir(), name, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nAs shown \\cite{read2024} and \\cite{ghost}.\n\\bibliographystyle{plain}\n\\bibliography{pliego}\n\\end{document}\n');
  const project = await registerProject(name);
  await send(page, 'PUT', `/api/v1/projects/${project.id}/references/${ref.id}`, {});
  const findings = `/api/v1/projects/${project.id}/research/findings`;
  const evidence = await send(page, 'POST', `${findings}/evidence`, { citekey: 'read2024', kind: 'source', dimension: 'Latency', statement: '3 ms per frame', quote: 'runs in three milliseconds', locator: 'p. 3' });
  await send(page, 'POST', `${findings}/evidence`, { citekey: 'read2024', kind: 'interpretation', dimension: 'Energy', statement: 'Probably low' });
  await send(page, 'POST', `${findings}/gaps`, { statement: 'Nobody measures energy', evidenceIds: [evidence.id], counterSearch: 'energy AND tinyml: 0 of 40' });

  await page.goto(`/projects/${project.id}/research?view=gaps`);
  const detail = page.getByRole('complementary', { name: 'Details' });
  await page.getByRole('row', { name: /Nobody measures energy/ }).click();
  const accept = detail.getByRole('button', { name: 'Accept the gap' });
  await expect(accept).toBeDisabled();
  await expect(detail.getByText('To accept it, first check the evidence it rests on.')).toBeVisible();
  await detail.getByRole('button', { name: 'Mark as checked: 3 ms per frame' }).click();
  await accept.click();
  await expect(detail.getByRole('button', { name: 'Review again', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /^Matrix/ }).click();
  const matrix = page.getByRole('table', { name: 'Matrix' });
  await expect(matrix.getByRole('columnheader', { name: /Reading in the Test/ })).toBeVisible();
  const inferred = matrix.getByRole('cell', { name: /Probably low/ });
  await expect(inferred.getByText('Interpretation', { exact: true })).toBeVisible();
  // The actions come with the pointer, and any cell can be sized from its corner.
  await expect(matrix.getByRole('button', { name: 'Mark as checked: Probably low' })).toBeHidden();
  await inferred.getByText('Probably low').hover();
  await expect(matrix.getByRole('button', { name: 'Mark as checked: Probably low' })).toBeVisible();
  const before = (await inferred.boundingBox())!;
  await page.mouse.move(before.x + before.width - 4, before.y + before.height - 4);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 4, before.y + before.height + 56, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await inferred.boundingBox())!.height - before.height)).toBe(60);
  await page.screenshot({ path: test.info().outputPath('matrix.png') });

  // The project's menu leads here from the editor.
  await openEditor(page, project.id);
  await page.getByRole('button', { name: /research|reading/ }).first().click();
  await page.getByRole('menuitem', { name: 'Research' }).click();
  await page.getByRole('table', { name: 'Articles' }).getByRole('row', { name: /read2024/ }).click();
  // An article opens over the table, without leaving it.
  await expect(page).toHaveURL(new RegExp(`/research\\?open=${ref.id}$`));
  const article = page.getByRole('complementary', { name: 'Reading in the Test' });
  await expect(article.getByRole('blockquote')).toContainText('runs in three milliseconds');
  await page.getByRole('button', { name: 'Mark as checked: Probably low' }).click();
  await expect(page.getByRole('status').filter({ hasText: '1 finding checked' })).toBeVisible();
  // The sidebar has nothing left to review; undoing brings it back, also after a reload.
  const tree = page.getByRole('list', { name: 'Research' }).getByRole('link', { name: new RegExp(name) });
  await expect(tree).not.toContainText('to review');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(tree).toContainText('1 to review');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Mark as checked: Probably low' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('article.png') });
  await article.getByRole('button', { name: /^Close the detail/ }).click();
  await expect(article).toBeHidden();
  await expect(page.getByRole('table', { name: 'Articles' })).toBeVisible();

  // In the editor: the card of the citation and what the rules find.
  await openEditor(page, project.id);
  await openFile(page, 'main.tex');
  const line = page.locator('.cm-line').filter({ hasText: 'As shown' });
  await expect(line).toBeVisible();
  const at = await line.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? '').indexOf('read2024');
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + 8);
      const r = range.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return null;
  });
  await page.mouse.move(at!.x - 40, at!.y);
  await page.mouse.move(at!.x, at!.y, { steps: 4 });
  const card = page.locator('.cm-citation-card');
  await expect(card).toContainText('Reading in the Test');
  await expect(card).toContainText('3 ms per frame');
  await expect(card).toContainText('Compare with the phone');
  await page.screenshot({ path: test.info().outputPath('card.png') });
  await page.mouse.move(5, 5);
  await page.getByRole('button', { name: 'Bibliography', exact: true }).click();
  await page.getByRole('button', { name: '1 reference to check' }).click();
  await expect(page.getByText('is cited and not defined.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('checks.png') });
});
