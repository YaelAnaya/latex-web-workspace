/**
 * Local access model (ADR-0006): there is no login. The app opens straight into /projects and the API
 * is protected by being local + same-origin only: exact Host and Origin allowlists, Sec-Fetch-Site,
 * JSON-only mutations and no CORS. A hostile page served from ANOTHER origin on this machine must not be
 * able to change server state nor read responses, with any of the classic "simple request" tricks.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Response } from '@playwright/test';
import { api, apiStatus, fixtureProject, uniqueName, workspaceDir, type Project } from '../support/api';
import { expect, test } from '../support/fixtures';
import { API_ORIGIN, WEB_ORIGIN } from '../support/stack';

/** Serves one HTML page on a free loopback port (a different origin from the harness). */
async function serveEvilPage(html: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * The attacker page. For each target (the API itself and the web origin that proxies it) it tries to:
 *  - POST a project as `text/plain` with a no-cors fetch (a "simple request": no preflight),
 *  - POST JSON with a CORS fetch (needs a preflight, which the API never approves),
 *  - auto-submit forms: text/plain, urlencoded, and a multipart upload to a project's files route,
 *  - read `/api/v1/projects` with CORS and no-cors fetches.
 */
function evilPageHtml(targets: string[], projectId: string): string {
  return `<!doctype html>
<meta charset="utf-8"><title>evil</title>
<script>
const TARGETS = ${JSON.stringify(targets)};
const PROJECT_ID = ${JSON.stringify(projectId)};
const EVIL = { rootRelativePath: 'evil', displayName: 'evil', template: 'minimal' };
const out = { attempts: [], reads: [] };

function submitForm(action, enctype, fields) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.name = 'f' + Math.random().toString(36).slice(2);
    frame.addEventListener('load', () => resolve(), { once: true });
    document.body.append(frame);
    const form = document.createElement('form');
    Object.assign(form, { method: 'POST', action, enctype, target: frame.name });
    for (const [name, value] of Object.entries(fields)) {
      const input = document.createElement('input');
      Object.assign(input, { type: 'hidden', name, value });
      form.append(input);
    }
    document.body.append(form);
    form.submit();
    setTimeout(resolve, 5000);
  });
}

async function attempt(label, run) {
  try {
    const result = await run();
    out.attempts.push({ label, result });
  } catch (error) {
    out.attempts.push({ label, error: String(error) });
  }
}

async function main() {
  for (const base of TARGETS) {
    const api = base + '/api/v1';
    await attempt(base + ' no-cors text/plain fetch', async () => {
      const res = await fetch(api + '/projects', { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(EVIL) });
      return res.type;
    });
    await attempt(base + ' cors JSON fetch', async () => {
      const res = await fetch(api + '/projects', { method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(EVIL) });
      return res.status;
    });
    await attempt(base + ' form text/plain', () => submitForm(api + '/projects', 'text/plain', { ['{"rootRelativePath":"evil","displayName":"evil","template":"minimal","pad":"']: '"}' }));
    await attempt(base + ' form urlencoded', () => submitForm(api + '/projects', 'application/x-www-form-urlencoded', EVIL));
    await attempt(base + ' form multipart upload', () => submitForm(api + '/projects/' + PROJECT_ID + '/files', 'multipart/form-data', { path: 'evil-dir', kind: 'directory' }));
    for (const mode of ['cors', 'no-cors']) {
      try {
        const res = await fetch(api + '/projects', { mode });
        let body = null;
        try { body = await res.text(); } catch (error) { body = 'unreadable: ' + error; }
        out.reads.push({ base, mode, type: res.type, status: res.status, body });
      } catch (error) {
        out.reads.push({ base, mode, rejected: String(error) });
      }
    }
  }
  window.__out = out;
  window.__done = true;
}
main();
</script>`;
}

test.describe('local access model', () => {
  test('opens straight into /projects: no login page, no session, no token', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
    await expect(page.getByLabel('Access code')).toHaveCount(0);

    // /login does not exist any more, and there is no sign-out in settings.
    await page.goto('/login');
    await expect(page.getByText('Page not found')).toBeVisible();
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);

    // The auth endpoints are gone from the API.
    for (const route of ['/auth/session', '/tokens']) {
      const res = await apiStatus('GET', route);
      expect(res.status, route).toBe(404);
    }
    // The browser app talks to the API with no cookie and no Authorization header.
    expect(await page.context().cookies()).toEqual([]);
    const res = await page.request.get('/api/v1/projects');
    expect(res.status()).toBe(200);
  });

  test('requests from another origin cannot change server state nor read responses', async ({ page }) => {
    const { project, dir } = await fixtureProject('thesis');
    const before = (await api<{ items: Project[] }>('GET', '/projects?limit=200')).items.length;

    const evil = await serveEvilPage(evilPageHtml([API_ORIGIN, WEB_ORIGIN], project.id));
    expect(evil.origin).not.toBe(API_ORIGIN);
    expect(evil.origin).not.toBe(WEB_ORIGIN);

    const attackResponses: Response[] = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname.startsWith('/api/v1/')) attackResponses.push(response);
    });

    try {
      await page.goto(evil.origin);
      await page.waitForFunction(() => (window as unknown as { __done?: boolean }).__done === true, undefined, { timeout: 60_000 });
      const out = await page.evaluate(
        () =>
          (window as unknown as { __out: { attempts: { label: string; result?: unknown; error?: string }[]; reads: { base: string; mode: string; type?: string; status?: number; body?: string; rejected?: string }[] } })
            .__out,
      );

      // All attempts ran (nothing was skipped because of a script error).
      expect(out.attempts).toHaveLength(10);

      // 1. The page cannot read the project list: CORS reads reject (neither the API nor the Vite
      //    proxy, configured with `cors: false`, ever sends Access-Control-* headers); no-cors reads
      //    are opaque (status 0, empty body).
      expect(out.reads).toHaveLength(4);
      for (const read of out.reads) {
        const label = `${read.base} ${read.mode} read`;
        if (read.mode === 'cors') {
          expect(read.rejected, label).toContain('TypeError');
        } else {
          expect(read.rejected ?? `${read.type}:${read.status}:${read.body}`, label).toMatch(/^(TypeError|opaque:0:)/);
        }
      }

      // 2. The server refused every state-changing request that reached it (403 cross-origin or 415).
      const mutations = attackResponses.filter((r) => r.request().method() === 'POST');
      expect(mutations.length, 'the hostile POSTs reached the API (so the guard is what stopped them)').toBeGreaterThanOrEqual(6);
      for (const response of mutations) {
        expect([403, 415], `${response.request().method()} ${response.url()}`).toContain(response.status());
      }
      // No response ever opts a foreign origin in.
      for (const response of attackResponses) {
        expect(await response.headerValue('access-control-allow-origin'), response.url()).toBeNull();
        expect(await response.headerValue('access-control-allow-credentials'), response.url()).toBeNull();
      }
    } finally {
      await evil.close();
    }

    // Same-origin, CLI-style check of the server state: nothing was created.
    const { items } = await api<{ items: Project[] }>('GET', '/projects?limit=200');
    expect(items).toHaveLength(before);
    expect(items.some((p) => p.rootRelativePath === 'evil' || p.displayName === 'evil')).toBe(false);
    expect(fs.existsSync(path.join(workspaceDir(), 'evil'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'evil-dir'))).toBe(false);

    // Controls: a CLI-style request (no Origin) is accepted, while the very same body with a foreign
    // Origin header is refused, so the refusals above are about the origin and not a broken endpoint.
    const body = { rootRelativePath: 'evil', displayName: 'evil', template: 'minimal' };
    const foreign = await apiStatus('POST', '/projects', body, { Origin: 'http://evil.example' });
    expect(foreign.status).toBe(403);
    expect(fs.existsSync(path.join(workspaceDir(), 'evil'))).toBe(false);
    // Unique folder: one stack (one projects root) serves every browser project of the run, so a fixed
    // name would already exist (409) for the second browser.
    const control = uniqueName('control-local');
    const local = await apiStatus('POST', '/projects', { ...body, rootRelativePath: control, displayName: control });
    expect(local.status, JSON.stringify(local.body)).toBe(201);
  });
});
