import { expect, test } from '@playwright/test';

/** ADR-0016: collections, tags and marks, from the table to the filters, against the real API. */
test('a selection is filed, tagged, filtered and found again after a reload', async ({ page }) => {
  const bibtex = ['orga2023', 'orgb2024', 'orgc2025'].map((key) => `@article{${key}, title = {About ${key}}, author = {Doe, Jane}, year = ${key.slice(-4)}}`).join('\n');
  await page.goto('/library');
  const imported = await page.request.post('/api/v1/library/import', { headers: { 'Content-Type': 'application/json' }, data: { bibtex, resolutions: {} } });
  expect(imported.ok()).toBe(true);
  await page.goto('/library?q=orga2023');
  const row = (key: string) => page.getByRole('row').filter({ has: page.getByText(key, { exact: true }) });
  await expect(row('orga2023')).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveValue('orga2023');
  await page.getByRole('searchbox').fill('About org');
  await row('orga2023').getByRole('checkbox').click();
  await row('orgb2024').getByRole('checkbox').click();

  await page.getByRole('button', { name: 'Organize' }).click();
  const panel = page.getByRole('dialog', { name: 'Organize' });
  await panel.getByRole('textbox').fill('Methods');
  await panel.getByRole('button', { name: 'Create the collection “Methods”' }).click();
  await expect(panel.getByRole('checkbox', { name: 'Methods' })).toBeChecked();
  await panel.getByRole('textbox').fill('TinyML');
  await panel.getByRole('button', { name: 'Create the tag “TinyML”' }).click();
  await expect(panel.getByRole('checkbox', { name: 'TinyML' })).toBeChecked();
  await page.screenshot({ path: test.info().outputPath('organise.png') });

  // Rename the tag where it is managed.
  await panel.getByRole('button', { name: 'Manage collections and tags' }).click();
  const manage = page.getByRole('dialog', { name: 'Collections and tags' });
  await manage.getByRole('textbox', { name: 'Name of TinyML' }).fill('Tiny ML');
  await page.keyboard.press('Enter');
  await expect(manage.getByRole('textbox', { name: 'Name of Tiny ML' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('manage.png') });
  await page.keyboard.press('Escape');
  // The focus goes back to the button that led there, and Escape then clears the selection.
  await expect(page.getByRole('button', { name: 'Organize' })).toBeFocused();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('dialog', { name: 'Filters' }).getByRole('checkbox', { name: /^Methods/ }).click();
  await page.screenshot({ path: test.info().outputPath('filters.png') });
  await page.keyboard.press('Escape');
  await expect(row('orgc2025')).toHaveCount(0);
  await page.reload();
  await expect(row('orgb2024')).toBeVisible();
  await expect(row('orgc2025')).toHaveCount(0);

  await page.getByRole('cell', { name: 'orga2023', exact: true }).click();
  const section = page.getByRole('region', { name: 'Organization' });
  await section.getByRole('button', { name: 'Favorite', exact: true }).click();
  await section.getByRole('combobox', { name: 'Reading state' }).selectOption('reading');
  await expect(section.getByText('Tiny ML')).toBeVisible();
  await expect(row('orga2023').getByRole('img', { name: 'Favorite' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('detail.png') });
});
