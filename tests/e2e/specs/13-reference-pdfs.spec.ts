import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

/** ADR-0014: real PDFs, read by PDF.js in the browser and stored by the API. */

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function pdf(page: Page, body: string): Promise<Buffer> {
  const scratch = await page.context().newPage();
  await scratch.setContent(`<h1>${body}</h1>`);
  const bytes = await scratch.pdf();
  await scratch.close();
  return bytes;
}

test('dropped PDFs are recognised, saved, opened and removed', async ({ page }) => {
  const bibtex = [
    '@article{pdfdoi2023, title = {First article of the test}, year = 2023, doi = {10.5555/PDF.2023.1}}',
    '@article{pdftitle2024, title = {A Sufficiently Long Title about Compression}, year = 2024}',
  ].join('\n');
  await page.goto('/library');
  const imported = await page.request.post('/api/v1/library/import', { headers: JSON_HEADERS, data: { bibtex, resolutions: {} } });
  expect(imported.ok()).toBe(true);
  await page.reload();

  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=file]').setInputFiles([
    { name: 'download.pdf', mimeType: 'application/pdf', buffer: await pdf(page, 'Paper. DOI: 10.5555/pdf.2023.1') },
    { name: '1234.pdf', mimeType: 'application/pdf', buffer: await pdf(page, 'A Sufficiently Long Title about Compression') },
  ]);
  const pick = (name: string) => dialog.getByRole('combobox', { name: new RegExp(name.replace('.', '\\.')) });
  await expect(pick('download.pdf').locator('option:checked')).toHaveText(/^pdfdoi2023/);
  await expect(pick('1234.pdf')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Use it' }).click();
  await page.screenshot({ path: test.info().outputPath('dialog.png') });
  await dialog.getByRole('button', { name: 'Save PDFs' }).click();
  await expect(dialog).toBeHidden();

  const link = page.getByRole('link', { name: 'Open the PDF of pdfdoi2023' });
  // The link opens the reader (ADR-0017), which reads the file from the API.
  const id = /^\/library\/([^/]+)\/read$/.exec((await link.getAttribute('href'))!)![1]!;
  // The page's own request, as Chrome sends it: same origin and with ranges.
  const got = await page.evaluate(async (url) => {
    const res = await fetch(url, { headers: { Range: 'bytes=0-4' } });
    return { status: res.status, text: await res.text() };
  }, `/api/v1/library/references/${id}/file`);
  expect(got).toEqual({ status: 206, text: '%PDF-' });

  await page.getByRole('cell', { name: 'pdfdoi2023', exact: true }).click();
  const section = page.getByRole('region', { name: 'PDF' });
  await expect(section.getByText(/expires in 30 days/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('inspector.png') });
  await section.getByRole('button', { name: 'Remove PDF' }).click();
  await expect(section.getByText('No PDF.')).toBeVisible();
  await expect(link).toHaveCount(0);

  // A sign-in page saved as .pdf is refused.
  await section.locator('input[type=file]').setInputFiles({ name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('<html>') });
  await expect(page.getByText(/not a PDF/).first()).toBeVisible();
});
