/**
 * Git (FR-14): "Git: detect repo at root, explicitly initialize, current branch, status, diff,
 * stage/unstage per file and local commit; view recent history." Acceptance: "In a fixture repo,
 * modify, view diff, selective stage and commit with configured identity; unstaged changes are
 * preserved; ... No destructive reset, push, pull or credential handling."
 * Trusted-only (FR-12 interplay): untrusted projects only get the "only available in trusted projects" state.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { api, fixtureProject } from '../support/api';
import { editorText, expect, expectDirty, openFile, openWorkspace, placeCursor, saveActive, selectActivity, test } from '../support/fixtures';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trimEnd();
}

/** The remembered commit identity is app-wide state: clear it so every test starts from "no identity". */
async function clearGitIdentity(): Promise<void> {
  await api('PUT', '/git/identity', { identity: null });
}

const AUTHOR = { name: 'Ada Lovelace', email: 'ada@example.org' };

test.describe('git', () => {
  test('init, initial commit, selective stage + diff + commit, history; unstaged bytes preserved', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    await clearGitIdentity();
    await openWorkspace(page, project.id);
    await selectActivity(page, 'Source control');

    // Not a repository: explicit init (never automatic).
    await expect(page.getByText('No Git repository', { exact: true })).toBeVisible();
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
    await page.getByRole('button', { name: 'Initialize repository' }).click();

    // Status lists the files as untracked.
    const untracked = page.getByRole('list', { name: 'Untracked files' });
    await expect(untracked.getByTitle('main.tex', { exact: true })).toBeVisible();
    await expect(untracked.getByTitle('refs.bib', { exact: true })).toBeVisible();
    await expect(untracked.getByTitle('chapters/intro.tex', { exact: true })).toBeVisible();
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);

    // Initial commit: stage all, message, identity dialog (name/email entered here).
    await page.getByRole('button', { name: 'Stage all in Untracked files' }).click();
    const staged = page.getByRole('list', { name: 'Staged changes' });
    await expect(staged.getByTitle('main.tex', { exact: true })).toBeVisible();
    const message = page.getByRole('textbox', { name: 'Commit message' });
    await message.fill('Initial commit');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Who is committing?' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name').fill(AUTHOR.name);
    await dialog.getByLabel('Email').fill(AUTHOR.email);
    await dialog.getByRole('button', { name: 'Commit' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: /^Committed / })).toBeVisible();
    await expect(page.getByText('Working tree clean.')).toBeVisible();
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(dir, 'log', '-1', '--format=%an|%ae|%s')).toBe(`${AUTHOR.name}|${AUTHOR.email}|Initial commit`);

    // Modify two files through the editor + save.
    await selectActivity(page, 'Explorer');
    await openFile(page, 'main.tex');
    await placeCursor(page, '\\begin{document}', '\\begin{document}'.length);
    await page.keyboard.type('\n% edited main');
    await saveActive(page);
    await expect.poll(() => fs.readFileSync(path.join(dir, 'main.tex'), 'utf8')).toContain('% edited main');
    await openFile(page, 'chapters/method.tex');
    await placeCursor(page, '\\section', 0);
    await page.keyboard.type('% edited method\n');
    await saveActive(page);
    await expect.poll(() => fs.readFileSync(path.join(dir, 'chapters/method.tex'), 'utf8')).toContain('% edited method');
    const methodBytes = fs.readFileSync(path.join(dir, 'chapters/method.tex'));

    await selectActivity(page, 'Source control');
    await page.getByRole('button', { name: 'Refresh Git status' }).click();
    const changes = page.getByRole('list', { name: 'Changes', exact: true });
    await expect(changes.getByTitle('main.tex', { exact: true })).toBeVisible();
    await expect(changes.getByTitle('chapters/method.tex', { exact: true })).toBeVisible();

    // Diff of one file: added line shown, nothing removed.
    await changes.getByTitle('main.tex', { exact: true }).click();
    const diffDialog = page.getByRole('dialog', { name: /Changes in main\.tex/ });
    await expect(diffDialog).toBeVisible();
    const added = diffDialog.locator('[data-line="add"]');
    await expect(added).toContainText('% edited main');
    await expect(diffDialog.getByText('1 added, 0 removed')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(diffDialog).toBeHidden();

    // Stage only main.tex, commit.
    const row = changes.getByRole('listitem').filter({ hasText: 'main.tex' });
    await row.hover();
    await row.getByRole('button', { name: 'Stage main.tex' }).click();
    await expect(staged.getByTitle('main.tex', { exact: true })).toBeVisible();
    await expect(staged.getByTitle('chapters/method.tex', { exact: true })).toHaveCount(0);
    await expect(changes.getByTitle('chapters/method.tex', { exact: true })).toBeVisible();
    await message.fill('Edit main only');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    // Identity was remembered at the first commit: no dialog this time.
    await expect(page.getByRole('status').filter({ hasText: /^Committed / })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // History shows both commits (newest first).
    await page.getByRole('button', { name: 'History' }).click();
    const history = page.getByRole('list', { name: 'History' });
    await expect(history.getByRole('listitem')).toHaveCount(2);
    await expect(history.getByRole('listitem').first()).toContainText('Edit main only');
    await expect(history.getByRole('listitem').first()).toContainText(AUTHOR.name);

    // Verify with real git: the commit holds only the staged file, with the entered identity.
    expect(git(dir, 'log', '-1', '--format=%an|%ae|%s')).toBe(`${AUTHOR.name}|${AUTHOR.email}|Edit main only`);
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(['main.tex']);
    expect(git(dir, 'status', '--porcelain')).toBe(' M chapters/method.tex');
    expect(fs.readFileSync(path.join(dir, 'chapters/method.tex')).equals(methodBytes)).toBe(true);
  });

  test('unsaved editor buffers are flagged in the changed-files list', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    await clearGitIdentity();
    await openWorkspace(page, project.id);
    await selectActivity(page, 'Source control');
    await page.getByRole('button', { name: 'Initialize repository' }).click();
    await page.getByRole('button', { name: 'Stage all in Untracked files' }).click();
    await page.getByRole('textbox', { name: 'Commit message' }).fill('base');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Who is committing?' });
    await dialog.getByLabel('Name').fill(AUTHOR.name);
    await dialog.getByLabel('Email').fill(AUTHOR.email);
    await dialog.getByRole('button', { name: 'Commit' }).click();
    await expect(page.getByText('Working tree clean.')).toBeVisible();

    // Change on disk (so git lists it) AND keep an unsaved buffer on top of it.
    await selectActivity(page, 'Explorer');
    await openFile(page, 'chapters/intro.tex');
    await placeCursor(page, '\\section', 0);
    await page.keyboard.type('% saved edit\n');
    await saveActive(page);
    await expect.poll(() => fs.readFileSync(path.join(dir, 'chapters/intro.tex'), 'utf8')).toContain('% saved edit');
    await page.keyboard.type('% unsaved edit\n');
    await expectDirty(page, 'chapters/intro.tex');
    expect(await editorText(page)).toContain('% unsaved edit');
    expect(fs.readFileSync(path.join(dir, 'chapters/intro.tex'), 'utf8')).not.toContain('% unsaved edit');

    await selectActivity(page, 'Source control');
    const row = page.getByRole('list', { name: 'Changes', exact: true }).getByTitle('chapters/intro.tex', { exact: true });
    // The editor reports its dirty set to the server through the lease heartbeat (async); refresh until it lands.
    await expect(async () => {
      await page.getByRole('button', { name: 'Refresh Git status' }).click();
      await expect(row).toContainText('Unsaved changes in the editor', { timeout: 1500 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByText('Git only sees saved files. 1 file(s) have unsaved changes in the editor.')).toBeVisible();
  });

  test('untrusted projects get no Git access', async ({ loggedIn: page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: false });
    await openWorkspace(page, project.id);
    await selectActivity(page, 'Source control');
    await expect(page.getByText('Git is only available in trusted projects')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Initialize repository' })).toHaveCount(0);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
  });
});
