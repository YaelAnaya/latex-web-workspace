/**
 * Projects (FR-01) — PRD §3:
 *   "create from a minimal template in a new/empty directory; open an existing folder inside the
 *    mounted root; ... Open a project with main.tex, chapters/ and refs.bib ...; prevent escapes
 *    from the root."
 *
 * Evidence:
 *  - create from template through the UI (disk + explorer), rejected in a non-empty folder
 *  - register an existing folder through the server-side folder picker; already-registered is disabled
 *  - root escapes rejected: symlinks hidden in the picker, no navigation above the root, API 4xx
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { api, apiStatus, copyFixture, fixtureProject, uniqueName, workspaceDir } from '../support/api';
import { expect, test, treeItem } from '../support/fixtures';

const INVALID_PATH = 'Use a relative path without “..”, a leading “/” or hidden components.';

interface DirList {
  parent: string;
  items: { name: string; relativePath: string; projectId: string | null }[];
  nextCursor: string | null;
}

/** Every directory name the picker would show at `parent` (follows pagination). */
async function listAllDirectories(parent = ''): Promise<DirList['items']> {
  const all: DirList['items'] = [];
  let cursor: string | null = null;
  do {
    const query: string = `parent=${encodeURIComponent(parent)}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page: DirList = await api<DirList>('GET', `/workspace/directories?${query}`);
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

async function openFolderPicker(page: Page): Promise<Locator> {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'Open folder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Open workspace folder' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The picker option for a folder, loading further pages until it shows up. */
async function pickerOption(dialog: Locator, name: string): Promise<Locator> {
  const option = dialog.getByRole('option').filter({ has: dialog.page().getByText(name, { exact: true }) });
  const more = dialog.getByRole('button', { name: 'Load more' });
  for (let i = 0; i < 20; i++) {
    if (await option.count()) break;
    if (!(await more.isVisible())) break;
    await more.click();
  }
  return option;
}

async function openNewProjectDialog(page: Page): Promise<Locator> {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('create a project from the minimal template', () => {
  test('New project dialog creates main.tex in a new folder and lands in the workspace', async ({ loggedIn: page }) => {
    const dirName = uniqueName('tpl');
    const dialog = await openNewProjectDialog(page);
    await dialog.getByLabel('Name').fill('Template paper');
    // The path follows the name until edited; override it with a unique relative path.
    await dialog.getByLabel('Relative path').fill(dirName);
    await dialog.getByRole('button', { name: 'Create project' }).click();

    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('tree', { name: 'Explorer' })).toBeVisible();
    await expect(treeItem(page, 'main.tex')).toBeVisible();

    const root = path.join(workspaceDir(), dirName);
    expect(fs.existsSync(path.join(root, 'main.tex'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'main.tex'), 'utf8')).toContain('\\documentclass');

    // It is a registered project with main.tex as the root file.
    const projectId = new URL(page.url()).pathname.split('/').pop()!;
    const project = await api<{ rootRelativePath: string; displayName: string; settings: { rootTex: string | null } }>('GET', `/projects/${projectId}`);
    expect(project.rootRelativePath).toBe(dirName);
    expect(project.displayName).toBe('Template paper');
    expect(project.settings.rootTex).toBe('main.tex');
  });

  test('an existing empty folder is accepted', async ({ loggedIn: page }) => {
    const dirName = uniqueName('empty');
    fs.mkdirSync(path.join(workspaceDir(), dirName));
    const dialog = await openNewProjectDialog(page);
    await dialog.getByLabel('Name').fill('Empty dir');
    await dialog.getByLabel('Relative path').fill(dirName);
    await dialog.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    await expect(treeItem(page, 'main.tex')).toBeVisible();
    expect(fs.existsSync(path.join(workspaceDir(), dirName, 'main.tex'))).toBe(true);
  });

  test('a non-empty folder is rejected with a visible error and left untouched', async ({ loggedIn: page }) => {
    const dirName = uniqueName('busy');
    const dir = path.join(workspaceDir(), dirName);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'precious.txt'), 'do not touch');
    const before = (await api<{ items: unknown[] }>('GET', '/projects?limit=200')).items.length;

    const dialog = await openNewProjectDialog(page);
    await dialog.getByLabel('Name').fill('Busy folder');
    await dialog.getByLabel('Relative path').fill(dirName);
    await dialog.getByRole('button', { name: 'Create project' }).click();

    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/\/projects$/);
    expect(fs.readdirSync(dir)).toEqual(['precious.txt']);
    expect(fs.readFileSync(path.join(dir, 'precious.txt'), 'utf8')).toBe('do not touch');
    expect((await api<{ items: unknown[] }>('GET', '/projects?limit=200')).items.length).toBe(before);
  });

  test('the dialog validates paths: "../x" and absolute paths show the invalid-path error', async ({ loggedIn: page }) => {
    const dialog = await openNewProjectDialog(page);
    await dialog.getByLabel('Name').fill('Escape');
    const pathField = dialog.getByLabel('Relative path');
    const submit = dialog.getByRole('button', { name: 'Create project' });

    for (const bad of ['../x', '/abs/path', 'a/../../x', '.hidden']) {
      await pathField.fill(bad);
      await submit.click();
      await expect(dialog.getByText(INVALID_PATH), bad).toBeVisible();
      await expect(pathField, bad).toHaveAttribute('aria-invalid', 'true');
      await expect(page, bad).toHaveURL(/\/projects$/);
    }
    expect(fs.existsSync(path.join(workspaceDir(), '..', 'x'))).toBe(false);
    expect(fs.existsSync('/abs/path')).toBe(false);
  });
});

test.describe('open an existing folder from the mounted root', () => {
  test('the picker registers the thesis fixture and the workspace shows main.tex, chapters/ and refs.bib', async ({ loggedIn: page }) => {
    const name = uniqueName('thesis-open');
    copyFixture('thesis', name);
    const dialog = await openFolderPicker(page);

    const option = await pickerOption(dialog, name);
    await expect(option).toBeVisible();
    await expect(option).not.toContainText('Already registered');
    await option.getByRole('button', { name, exact: false }).first().click();
    await expect(option).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByText(`Selected: ${name}`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Open this folder' }).click();

    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    await expect(treeItem(page, 'main.tex')).toBeVisible();
    await expect(treeItem(page, 'chapters')).toBeVisible();
    await expect(treeItem(page, 'refs.bib')).toBeVisible();
    await treeItem(page, 'chapters').click();
    await expect(treeItem(page, 'chapters/intro.tex')).toBeVisible();
    await expect(treeItem(page, 'chapters/method.tex')).toBeVisible();
    // Registering writes nothing into the folder.
    expect(fs.readdirSync(path.join(workspaceDir(), name)).sort()).toEqual(['chapters', 'main.tex', 'refs.bib']);
  });

  test('the picker can browse into a folder and register a nested project', async ({ loggedIn: page }) => {
    const outer = uniqueName('outer');
    const inner = 'thesis';
    copyFixture('thesis', `${outer}/${inner}`);
    const dialog = await openFolderPicker(page);

    const outerOption = await pickerOption(dialog, outer);
    await outerOption.getByRole('button', { name: `Open ${outer}` }).click();
    // Breadcrumb shows where we are and "Up one level" is now enabled.
    await expect(dialog.getByRole('button', { name: outer, exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(dialog.getByRole('button', { name: 'Up one level' })).toBeEnabled();
    const innerOption = dialog.getByRole('option').filter({ hasText: inner });
    await innerOption.getByRole('button', { name: inner, exact: true }).click();
    await expect(dialog.getByText(`Selected: ${outer}/${inner}`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Open this folder' }).click();

    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    await expect(treeItem(page, 'main.tex')).toBeVisible();
    const projectId = new URL(page.url()).pathname.split('/').pop()!;
    const project = await api<{ rootRelativePath: string }>('GET', `/projects/${projectId}`);
    expect(project.rootRelativePath).toBe(`${outer}/${inner}`);
  });

  test('an already registered folder is shown as such and cannot be selected', async ({ loggedIn: page }) => {
    const { name } = await fixtureProject('thesis');
    const dialog = await openFolderPicker(page);
    const option = await pickerOption(dialog, name);
    await expect(option).toBeVisible();
    await expect(option).toContainText('Already registered');
    await expect(option).toHaveAttribute('aria-disabled', 'true');
    await expect(option.getByRole('button').first()).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Open this folder' })).toBeDisabled();
  });
});

test.describe('the mounted root cannot be escaped', () => {
  test('a symlink to a directory outside the root is not listed, nor can it be browsed or registered', async ({ loggedIn: page }) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-outside-'));
    fs.mkdirSync(path.join(outside, 'secret-sub'));
    const linkName = uniqueName('link-out');
    const safeName = uniqueName('safe-dir');
    fs.mkdirSync(path.join(workspaceDir(), safeName));
    fs.symlinkSync(outside, path.join(workspaceDir(), linkName), 'dir');
    try {
      // UI: the real directory is listed, the symlink is not.
      const dialog = await openFolderPicker(page);
      await expect(await pickerOption(dialog, safeName)).toBeVisible();
      await expect(dialog.getByText(linkName, { exact: true })).toHaveCount(0);

      // API: same, and browsing/registering through the link is refused.
      const names = (await listAllDirectories()).map((d) => d.name);
      expect(names).toContain(safeName);
      expect(names).not.toContain(linkName);
      const browse = await apiStatus('GET', `/workspace/directories?parent=${encodeURIComponent(linkName)}`);
      expect(browse.status, JSON.stringify(browse.body)).toBeGreaterThanOrEqual(400);
      expect(browse.status).toBeLessThan(500);
      const nested = await apiStatus('GET', `/workspace/directories?parent=${encodeURIComponent(`${linkName}/secret-sub`)}`);
      expect(nested.status).toBeGreaterThanOrEqual(400);
      expect(nested.status).toBeLessThan(500);
      const register = await apiStatus('POST', '/projects', { rootRelativePath: linkName, displayName: 'via link' });
      expect(register.status, JSON.stringify(register.body)).toBeGreaterThanOrEqual(400);
      expect(register.status).toBeLessThan(500);
      const create = await apiStatus('POST', '/projects', { rootRelativePath: `${linkName}/new`, displayName: 'via link', template: 'minimal' });
      expect(create.status, JSON.stringify(create.body)).toBeGreaterThanOrEqual(400);
      expect(create.status).toBeLessThan(500);
      expect(fs.readdirSync(outside).sort()).toEqual(['secret-sub']);
      expect(fs.readdirSync(path.join(outside, 'secret-sub'))).toEqual([]);
    } finally {
      fs.rmSync(path.join(workspaceDir(), linkName), { force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('the picker never goes above the workspace root', async ({ loggedIn: page }) => {
    const name = uniqueName('nav');
    fs.mkdirSync(path.join(workspaceDir(), name, 'child'), { recursive: true });
    const dialog = await openFolderPicker(page);
    const up = dialog.getByRole('button', { name: 'Up one level' });
    const rootCrumb = dialog.getByRole('button', { name: 'Workspace root' });

    await expect(up).toBeDisabled();
    await expect(rootCrumb).toHaveAttribute('aria-current', 'location');

    const option = await pickerOption(dialog, name);
    await option.getByRole('button', { name: `Open ${name}` }).click();
    await expect(up).toBeEnabled();
    await dialog.getByRole('option').filter({ hasText: 'child' }).getByRole('button', { name: 'Open child' }).click();
    await expect(dialog.getByRole('button', { name: 'child', exact: true })).toHaveAttribute('aria-current', 'location');

    await up.click();
    await expect(dialog.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'location');
    await up.click();
    await expect(rootCrumb).toHaveAttribute('aria-current', 'location');
    await expect(up).toBeDisabled();
    // Still listing the root, not its parent.
    await expect(await pickerOption(dialog, name)).toBeVisible();
  });

  test('the API rejects parent traversal and absolute paths and creates nothing outside the root', async () => {
    const outsideName = uniqueName('x-escape');
    const outsideAbs = path.join(os.tmpdir(), outsideName);
    const siblingOfRoot = path.join(workspaceDir(), '..', outsideName);

    for (const parent of ['..', '/etc', '../..', 'a/../..', '%2e%2e', '/']) {
      const res = await apiStatus('GET', `/workspace/directories?parent=${encodeURIComponent(parent)}`);
      expect(res.status, `parent=${parent}: ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(400);
      expect(res.status, `parent=${parent}`).toBeLessThan(500);
    }
    // Sanity: the root itself lists fine and holds none of /etc's entries.
    const rootItems = (await listAllDirectories()).map((d) => d.name);
    expect(rootItems).not.toContain('passwd');

    for (const rel of [`../${outsideName}`, outsideAbs, `a/../../${outsideName}`, `/${outsideName}`, '..']) {
      const res = await apiStatus('POST', '/projects', { rootRelativePath: rel, displayName: 'escape', template: 'minimal' });
      expect(res.status, `rootRelativePath=${rel}: ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(400);
      expect(res.status, `rootRelativePath=${rel}`).toBeLessThan(500);
      const register = await apiStatus('POST', '/projects', { rootRelativePath: rel, displayName: 'escape' });
      expect(register.status, `register ${rel}`).toBeGreaterThanOrEqual(400);
      expect(register.status, `register ${rel}`).toBeLessThan(500);
    }
    expect(fs.existsSync(outsideAbs)).toBe(false);
    expect(fs.existsSync(siblingOfRoot)).toBe(false);
    expect(fs.existsSync(path.join('/', outsideName))).toBe(false);
  });
});
