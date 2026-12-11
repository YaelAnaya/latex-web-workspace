/** Auth (FR-16, APP_FLOW §2): browser login with one-time CLI codes, guard, logout. */
import { api, mintBrowserCode } from '../support/api';
import { expect, loginViaUi, test } from '../support/fixtures';

test.describe('auth', () => {
  test('unauthenticated visits redirect to /login and come back after signing in', async ({ page }) => {
    await page.goto('/projects');
    await expect(page).toHaveURL(/\/login\?redirect=%2Fprojects/);
    await expect(page.getByRole('heading', { name: 'Local access' })).toBeVisible();

    // A call without authorization fails (FR-16).
    const res = await page.request.get('/api/v1/projects');
    expect(res.status()).toBe(401);

    const code = await mintBrowserCode();
    await page.getByLabel('Access code').fill(code);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  });

  test('bad, reused and expired codes are rejected without leaking details', async ({ page }) => {
    await page.goto('/login');
    const input = page.getByLabel('Access code');
    const submit = page.getByRole('button', { name: 'Sign in' });
    const invalid = page.getByText('The code is invalid or expired. Generate a new one with the CLI.');

    await input.fill('NOT-A-REAL-CODE');
    await submit.click();
    await expect(invalid).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(/\/login/);

    // Single use: consume a code through the API, then try it in the UI.
    const used = await mintBrowserCode();
    const first = await page.request.post('/api/v1/auth/session', {
      data: { code: used },
      headers: { Origin: new URL(page.url()).origin },
    });
    expect(first.status()).toBe(201);
    await page.context().clearCookies();
    await input.fill(used);
    await submit.click();
    await expect(invalid).toBeVisible();

    // Expired: shortest TTL the API allows (5 s), then wait past it.
    const expiring = await api<{ code: string; expiresAt: string }>('POST', '/auth/browser-codes', { ttlSeconds: 5 });
    await expect.poll(() => Date.now() > Date.parse(expiring.expiresAt) + 500, { timeout: 10_000, intervals: [500] }).toBe(true);
    await input.fill(expiring.code);
    await submit.click();
    await expect(invalid).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('a signed-in user skips the login form', async ({ page }) => {
    await loginViaUi(page);
    await page.goto('/login');
    await expect(page).toHaveURL(/\/projects$/);
  });

  test('logout ends the session and protects routes again', async ({ page }) => {
    await loginViaUi(page);
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    const res = await page.request.get('/api/v1/auth/session');
    expect(res.status()).toBe(401);
    await page.goto('/projects');
    await expect(page).toHaveURL(/\/login\?redirect=/);
  });
});
