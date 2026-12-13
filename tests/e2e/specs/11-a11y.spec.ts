/**
 * Accessibility (NFR-07): keyboard-operable core flows, visible focus, WCAG 2.1 A/AA with no
 * serious/critical axe violations on the main screens (project list, settings, workspace incl. a
 * populated PDF pane and an open dialog), and a working "Skip to content" link.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { api, fixtureProject, listBuilds, waitForBuild } from '../support/api';
import { editorContent, expect, mod, openFile, openWorkspace, selectActivity, test } from '../support/fixtures';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectNoSeriousViolations(page: Page, label: string): Promise<void> {
  // Contrast is computed on the rendered colours: let enter animations / transitions finish first.
  // Only time-based ones: scroll-driven animations (scroll fades) finish only when scrolled to the end.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.timeline instanceof DocumentTimeline && a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const report = blocking
    .map((v) => `${v.id} [${v.impact}] ${v.help}\n${v.nodes.map((n) => `    ${n.target.join(' >> ')}\n      ${n.failureSummary?.replace(/\n/g, '\n      ')}`).join('\n')}`)
    .join('\n');
  expect(blocking.length, `${label}: axe serious/critical violations\n${report}`).toBe(0);
}

test.describe('a11y', () => {
  test('settings table and the agents (MCP) dialog have no serious or critical axe violations', async ({ page }) => {
    await fixtureProject('thesis');
    await page.goto('/settings'); // redirects to /config
    const table = page.getByRole('table', { name: 'Settings' });
    await expect(table.getByRole('rowheader', { name: 'Agents (MCP)' })).toBeVisible();
    await expectNoSeriousViolations(page, '/config');
    await table.getByRole('row', { name: /Agents \(MCP\)/ }).getByRole('button', { name: 'Configure' }).click();
    await expect(page.getByRole('dialog', { name: 'Agents (MCP)' }).getByTestId('mcp-command')).toBeVisible();
    await expectNoSeriousViolations(page, '/config agents dialog');
  });

  test('project list has no serious or critical axe violations', async ({ page }) => {
    const { project } = await fixtureProject('thesis');
    await page.goto('/projects');
    await expect(page.getByRole('link', { name: new RegExp(project.displayName) })).toBeVisible();
    await expectNoSeriousViolations(page, '/projects');
  });

  test('workspace (file open, PDF built) and an open dialog have no serious or critical axe violations', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, 'main.tex');
    await page.getByRole('toolbar').getByRole('button', { name: 'Build', exact: true }).click();
    await expect(page.locator('section[aria-label="PDF"] canvas').first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole('group', { name: 'Compiler options' })).toContainText('Built');
    await expectNoSeriousViolations(page, 'workspace');

    // Other side panels.
    for (const name of ['Outline', 'Bibliography', 'Source control'] as const) {
      await selectActivity(page, name);
      await expectNoSeriousViolations(page, `workspace / ${name}`);
    }

    // An open dialog (commit identity prompt).
    await api('PUT', '/git/identity', { identity: null });
    await page.getByRole('button', { name: 'Initialize repository' }).click();
    await page.getByRole('button', { name: 'Stage all in Untracked files' }).click();
    await page.getByRole('textbox', { name: 'Commit message' }).fill('a11y');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Who is committing?' })).toBeVisible();
    await expectNoSeriousViolations(page, 'identity dialog');
  });

  test('keyboard only: reach the editor, build with the shortcut, visible focus on toolbar controls, skip link', async ({ page }) => {
    const { project } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    // Skip to content: first Tab stop on a freshly loaded page; activating it moves focus into <main>.
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#main');
    // The next Tab stop is inside <main>, i.e. the toolbar was skipped.
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate(() => !!document.getElementById('main')?.contains(document.activeElement))).toBe(true);

    // Focus indicators on every toolbar control reached with Tab.
    await openWorkspace(page, project.id);
    await expect(page.locator('header[role="toolbar"]')).toBeVisible();
    await page.keyboard.press('Tab'); // skip link
    const seen: { label: string; ok: boolean; detail: string }[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const inToolbar = !!el.closest('[role="toolbar"]');
        const cs = getComputedStyle(el);
        const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
        const ring = cs.boxShadow !== 'none' && cs.boxShadow !== '';
        return {
          inToolbar,
          label: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName,
          focusVisible: el.matches(':focus-visible'),
          outline,
          ring,
          detail: `outline=${cs.outlineStyle} ${cs.outlineWidth}; box-shadow=${cs.boxShadow}`,
        };
      });
      if (!info?.inToolbar) break;
      seen.push({ label: info.label, ok: info.focusVisible && (info.outline || info.ring), detail: info.detail });
    }
    expect(seen.length, 'tabbed through several toolbar controls').toBeGreaterThanOrEqual(4);
    expect(seen.filter((s) => !s.ok), JSON.stringify(seen, null, 1)).toEqual([]);

    // Reach the explorer tree with the keyboard, move to main.tex and open it.
    for (let i = 0; i < 40; i++) {
      const onTree = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'treeitem');
      if (onTree) break;
      await page.keyboard.press('Tab');
    }
    for (let i = 0; i < 12; i++) {
      const path = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.path);
      if (path === 'main.tex') break;
      await page.keyboard.press('ArrowDown');
    }
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.path)).toBe('main.tex');
    await page.keyboard.press('Enter');
    await expect(editorContent(page)).toBeVisible();

    // Tab into the editor content.
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate(() => !!document.activeElement?.closest('.cm-content'))) break;
      await page.keyboard.press('Tab');
    }
    expect(await page.evaluate(() => !!document.activeElement?.closest('.cm-content'))).toBe(true);

    // Build via the keyboard shortcut.
    await page.keyboard.press(`${mod}+Enter`);
    await expect.poll(async () => (await listBuilds(project.id)).length, { timeout: 15_000 }).toBe(1);
    const [build] = await listBuilds(project.id);
    const done = await waitForBuild(project.id, build!.id, 110_000);
    expect(done.status, JSON.stringify(done)).toBe('succeeded');
  });
});
