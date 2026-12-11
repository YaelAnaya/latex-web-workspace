/**
 * Agent patch proposals, UI side (FR-18; CLI_MCP §3 "Patch process").
 *
 * PRD evidence:
 *  - FR-18 "an agent can only propose a patch; a human reviews the exact diff and approves it in the UI;
 *    an MCP client can never approve nor write files directly"
 *
 * There is no authentication: the "agent" is a client that declares `X-Latexws-Client: mcp` with a fixed
 * `X-Latexws-Client-Id`, exactly like the latexws-mcp adapter. The guard rails are best-effort (see ADR-0006).
 *  - FR-18 "applying updates a clean editor tab live (no reload) and never touches a tab with unsaved changes"
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { api, fixtureProject, getDocument, MCP_HEADERS, type Project } from '../support/api';
import { editorTab, editorText, expect, expectClean, expectDirty, openFile, openWorkspace, placeCursor, selectActivity, test } from '../support/fixtures';

interface Proposal {
  id: string;
  status: string;
  digest: string;
  baseHash: string;
  path: string;
  unifiedDiff: string | null;
}

const OLD_LINE = '\\author{Fixture Author}';
const NEW_LINE = '\\author{Agent Edited}';

/** Canonical single-hunk unified diff (3 lines of context) replacing `OLD_LINE` by `NEW_LINE`. */
function buildDiff(file: string, text: string): string {
  const lines = text.split('\n');
  const at = lines.indexOf(OLD_LINE);
  expect(at, `${OLD_LINE} in ${file}`).toBeGreaterThan(2);
  const before = lines.slice(at - 3, at);
  const after = lines.slice(at + 1, at + 4);
  const count = before.length + 1 + after.length;
  return [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${at - 2},${count} +${at - 2},${count} @@`,
    ...before.map((l) => ` ${l}`),
    `-${OLD_LINE}`,
    `+${NEW_LINE}`,
    ...after.map((l) => ` ${l}`),
    '',
  ].join('\n');
}

async function propose(project: Project, file = 'main.tex'): Promise<Proposal> {
  const doc = await getDocument(project.id, file);
  return api<Proposal>(
    'POST',
    `/projects/${project.id}/proposals`,
    { path: file, baseHash: doc.diskHash, unifiedDiff: buildDiff(file, doc.text) },
    { headers: { ...MCP_HEADERS, 'Idempotency-Key': crypto.randomUUID() } },
  );
}

const badge = (page: Page) => page.getByTestId('activity-badge-proposals');

async function reviewInDialog(page: Page, file: string) {
  await selectActivity(page, /^Agent proposals/);
  await page.getByRole('button', { name: `Review proposal for “${file}”` }).click();
  const dialog = page.getByRole('dialog', { name: 'Review patch proposal' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('agent proposals', () => {
  test('propose as the MCP client → live badge → review diff → approve in the UI → apply updates the clean tab without reload (FR-18)', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, 'main.tex');
    await expectClean(page, 'main.tex');
    await expect.poll(() => editorText(page)).toContain(OLD_LINE);
    await expect(badge(page)).toHaveCount(0);
    await page.evaluate(() => ((window as unknown as { __noReload: number }).__noReload = 1));

    const proposal = await propose(project);
    expect(proposal.status).toBe('pending');

    // Badge follows the proposal.changed event live (no polling by the test, no reload).
    await expect(badge(page)).toHaveText('1', { timeout: 15_000 });
    await expect(page.getByRole('button', { name: /^Agent proposals, 1 pending proposal/ })).toBeVisible();

    const dialog = await reviewInDialog(page, 'main.tex');
    await expect(dialog).toContainText('Agent (MCP) · e2e agent');
    await expect(dialog.getByTestId('proposal-digest')).toHaveText(proposal.digest);
    await expect(dialog.getByTestId('proposal-base-hash')).toHaveText(proposal.baseHash);
    const diff = dialog.getByRole('region', { name: /main\.tex/ });
    await expect(diff).toContainText(OLD_LINE);
    await expect(diff).toContainText(NEW_LINE);
    // Nothing is written before approval.
    expect(fs.readFileSync(path.join(dir, 'main.tex'), 'utf8')).toContain(OLD_LINE);

    // An MCP client can never approve (human only), whatever the digest.
    const denied = await api<{ code?: string }>(
      'POST',
      `/projects/${project.id}/proposals/${proposal.id}/approve`,
      { digest: proposal.digest, baseHash: proposal.baseHash },
      { headers: MCP_HEADERS, expect: [403] },
    );
    expect(denied.code).toBe('HUMAN_REQUIRED');

    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(dialog.getByRole('status')).toContainText('Approved', { timeout: 15_000 });
    await expect(badge(page)).toHaveCount(0);
    expect((await api<Proposal>('GET', `/projects/${project.id}/proposals/${proposal.id}`)).status).toBe('approved');
    expect(fs.readFileSync(path.join(dir, 'main.tex'), 'utf8')).toContain(OLD_LINE);

    // The same agent applies the approved digest.
    const applied = await api<Proposal & { resultHash: string }>('POST', `/projects/${project.id}/proposals/${proposal.id}/apply`, { digest: proposal.digest }, { headers: MCP_HEADERS });
    expect(applied.status).toBe('applied');

    await expect.poll(() => editorText(page), { timeout: 15_000 }).toContain(NEW_LINE);
    expect(await editorText(page)).not.toContain(OLD_LINE);
    await expectClean(page, 'main.tex');
    expect(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload)).toBe(1);
    const onDisk = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    expect(onDisk).toContain(NEW_LINE);
    expect(onDisk).not.toContain(OLD_LINE);
    expect((await getDocument(project.id, 'main.tex')).diskHash).toBe(applied.resultHash);
    // The open dialog follows the proposal to its final state.
    await expect(dialog.getByRole('status')).toContainText('Applied', { timeout: 15_000 });
  });

  test('an MCP client cannot write files directly nor approve; the proposer cannot apply before approval (FR-18)', async () => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    const doc = await getDocument(project.id, 'main.tex');

    // Direct writes are a human operation: a client declaring `mcp` is refused and nothing changes on disk.
    const write = await api<{ code?: string }>(
      'PUT',
      `/projects/${project.id}/document`,
      { path: 'main.tex', text: doc.text.replace(OLD_LINE, NEW_LINE) },
      { headers: { ...MCP_HEADERS, 'If-Match': `"${doc.diskHash}"` }, expect: [403] },
    );
    expect(write.code).toBe('HUMAN_REQUIRED');
    expect(fs.readFileSync(path.join(dir, 'main.tex'), 'utf8')).toContain(OLD_LINE);

    // It can propose, but not approve or reject.
    const proposal = await propose(project);
    const approve = await api<{ code?: string }>('POST', `/projects/${project.id}/proposals/${proposal.id}/approve`, { digest: proposal.digest, baseHash: proposal.baseHash }, { headers: MCP_HEADERS, expect: [403] });
    expect(approve.code).toBe('HUMAN_REQUIRED');
    const reject = await api<{ code?: string }>('POST', `/projects/${project.id}/proposals/${proposal.id}/reject`, undefined, { headers: MCP_HEADERS, expect: [403] });
    expect(reject.code).toBe('HUMAN_REQUIRED');

    // Applying a pending (unapproved) proposal is refused.
    const early = await api<{ code?: string }>('POST', `/projects/${project.id}/proposals/${proposal.id}/apply`, { digest: proposal.digest }, { headers: MCP_HEADERS, expect: [409] });
    expect(early.code).toBeTruthy();
    expect(fs.readFileSync(path.join(dir, 'main.tex'), 'utf8')).toContain(OLD_LINE);
    expect((await api<Proposal>('GET', `/projects/${project.id}/proposals/${proposal.id}`)).status).toBe('pending');
  });

  test('a tab with unsaved changes is never overwritten: apply is refused (DIRTY_DOCUMENT) and the buffer stays untouched (FR-18)', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    await openWorkspace(page, project.id);
    await openFile(page, 'main.tex');
    await expect.poll(() => editorText(page)).toContain(OLD_LINE);

    const proposal = await propose(project);
    await expect(badge(page)).toHaveText('1', { timeout: 15_000 });
    const dialog = await reviewInDialog(page, 'main.tex');
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(dialog.getByRole('status')).toContainText('Approved', { timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // The user edits the same file without saving.
    await placeCursor(page, '\\maketitle', '\\maketitle'.length);
    await page.keyboard.type(' % my unsaved note');
    await expectDirty(page, 'main.tex');
    const buffer = await editorText(page);
    expect(buffer).toContain('% my unsaved note');

    // The editor reports its dirty paths to the server; until it does, the apply could win the race.
    await expect
      .poll(
        async () => {
          const res = await api<{ code?: string; status?: string }>('POST', `/projects/${project.id}/proposals/${proposal.id}/apply`, { digest: proposal.digest }, { headers: MCP_HEADERS, expect: [200, 409] });
          return res.code ?? res.status;
        },
        { timeout: 30_000, message: 'apply must be refused while the buffer is dirty' },
      )
      .toBe('DIRTY_DOCUMENT');

    expect(await editorText(page)).toBe(buffer);
    await expectDirty(page, 'main.tex');
    const onDisk = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    expect(onDisk).toContain(OLD_LINE);
    expect(onDisk).not.toContain('my unsaved note');

    // The user saves their own change: the file no longer has the proposal's base hash → conflict, still nothing lost.
    await page.keyboard.press('ControlOrMeta+s');
    await expectClean(page, 'main.tex');
    await expect
      .poll(
        async () => {
          const res = await api<{ code?: string; status?: string }>('POST', `/projects/${project.id}/proposals/${proposal.id}/apply`, { digest: proposal.digest }, { headers: MCP_HEADERS, expect: [200, 409] });
          return res.code ?? res.status;
        },
        { timeout: 30_000 },
      )
      .toBe('PROPOSAL_CONFLICT');
    expect((await api<Proposal>('GET', `/projects/${project.id}/proposals/${proposal.id}`)).status).toBe('conflict');
    expect(await editorText(page)).toBe(buffer);
    await expect(editorTab(page, 'main.tex')).toBeVisible();
    const final = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    expect(final).toContain('my unsaved note');
    expect(final).toContain(OLD_LINE);
  });
});
