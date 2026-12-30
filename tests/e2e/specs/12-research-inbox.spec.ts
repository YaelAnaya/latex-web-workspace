/**
 * Research inbox (ADR-0013), from what an agent proposes to the cited reference in the PDF build.
 *
 * The agent is a client that declares `X-Latexws-Client: mcp`, as `latexws-mcp` does; the MCP
 * server itself is covered by `apps/mcp/tests/test_mcp_research.py`. No academic platform is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import { api, apiStatus, clearLibrary, fixtureProject, MCP_HEADERS, startBuild, waitForBuild } from '../support/api';
import { expect, test } from '../support/fixtures';

const bib = (key: string, title: string, doi: string) => `@article{${key}, author = {Doe, Jane}, title = {${title}}, journal = {Test Journal}, year = {2024}, doi = {${doi}}}`;

test.describe('research inbox', () => {
  test.beforeEach(clearLibrary);

  test('an agent proposes, a person decides, and the accepted reference compiles in the project', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis', { trusted: true });
    // The published version of an article the library has as a preprint.
    await api('POST', '/library/references', { bibtex: bib('doe2023pre', 'Shared Title', '10.48550/arXiv.1') });
    const base = `/projects/${project.id}/research`;
    const headers = { headers: MCP_HEADERS };
    const session = await api<{ id: string }>('POST', `${base}/sessions`, { idempotencyKey: 'session-1', name: 'Inbox search', databases: ['Scopus'] }, headers);
    await api('POST', `${base}/sessions/${session.id}/queries`, { idempotencyKey: 'query-001', database: 'Scopus', query: 'TITLE(inbox)', platformTotal: 321, examined: 12 }, headers);
    const source = { database: 'Scopus' };
    const batch = {
      idempotencyKey: 'import-001',
      sessionId: session.id,
      items: [
        { bibtex: bib('doe2024inbox', 'Inbox Article', '10.1/inbox'), source, relevanceReason: 'Closest baseline' },
        { bibtex: bib('doe2024pub', 'Shared Title', '10.1/published'), source },
        { bibtex: bib('doe2024out', 'Unrelated Article', '10.1/out'), source },
      ],
    };
    await api('POST', `${base}/imports`, batch, headers);
    await api('POST', `${base}/imports`, batch, headers); // a retry adds nothing
    const refused = await apiStatus('POST', '/library/proposals/decisions', { decision: 'accept', proposalIds: ['x'] }, MCP_HEADERS);
    expect(refused.status).toBe(403);

    await page.goto('/library');
    await page.getByRole('button', { name: /^Proposals/ }).click();
    const inbox = page.getByRole('table', { name: 'Proposals' });
    const keys = inbox.locator('tr[data-row] td:nth-child(2)');
    await expect(keys).toHaveText(['doe2024inbox', 'doe2024out', 'doe2024pub']);
    await keys.first().click();
    const pane = page.getByRole('complementary', { name: 'Proposal details' });
    const search = pane.getByRole('region', { name: 'Inbox search' });
    await search.getByText('1 query').click();
    await expect(search.getByText('TITLE(inbox)')).toBeVisible();
    await expect(search.getByText(/321 reported by the platform/)).toBeVisible();

    // Filters: only the match with the library.
    await page.getByRole('button', { name: /^Filters/ }).click();
    const filters = page.getByRole('dialog', { name: 'Filters' });
    await filters.getByRole('checkbox', { name: /Already in library/ }).click();
    await expect(keys).toHaveText(['doe2024pub']);
    await page.screenshot({ path: test.info().outputPath('filters.png') });
    await filters.getByRole('button', { name: 'Clear filters' }).click();
    await page.keyboard.press('Escape');

    await pane.getByRole('button', { name: 'Add to library' }).click();
    await expect(keys).toHaveText(['doe2024out', 'doe2024pub']);
    // The pane moved to the next row.
    await expect(pane.getByRole('heading', { name: 'Unrelated Article' })).toBeVisible();
    await pane.getByRole('button', { name: 'Dismiss with a reason' }).click();
    await page.getByLabel('Reason for dismissing').fill('Out of scope');
    await page.keyboard.press('Enter');
    await expect(keys).toHaveText(['doe2024pub']);
    // The preprint is updated under the key the library already has.
    await pane.getByRole('button', { name: 'Update doe2023pre' }).click();
    await expect(keys).toHaveCount(0);

    await page.getByRole('button', { name: /^Filters/ }).click();
    await filters.getByText('Dismissed').click();
    await page.keyboard.press('Escape');
    await keys.first().click();
    await expect(pane.getByText('Reason: Out of scope')).toBeVisible();
    // A reload keeps the view and its filter; the plain address is the whole library.
    await page.reload();
    await expect(page.getByRole('table', { name: 'Proposals' }).getByText('doe2024out')).toBeVisible();
    await page.goto('/library');
    const table = page.getByRole('table', { name: 'Library' });
    await expect(table.getByText('doe2024inbox')).toBeVisible();
    await expect(table.getByText('doe2023pre')).toBeVisible();

    const generated = fs.readFileSync(path.join(dir, 'pliego.bib'), 'utf8');
    expect(generated).toContain('doe2024inbox');
    expect(generated).toContain('10.1/published');
    expect(generated).not.toContain('doe2024out');

    // Cited with BibTeX in a minimal document of the same project.
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nText \\cite{doe2024inbox}.\n\\bibliographystyle{plain}\n\\bibliography{pliego}\n\\end{document}\n');
    const build = await waitForBuild(project.id, (await startBuild(project.id)).id);
    expect(build.status).toBe('succeeded');
    const diagnostics = await api<{ items: { message: string }[] }>('GET', `/projects/${project.id}/diagnostics?source=build`);
    expect(diagnostics.items.filter((d) => /undefined|doe2024inbox/i.test(d.message))).toEqual([]);
  });
});
