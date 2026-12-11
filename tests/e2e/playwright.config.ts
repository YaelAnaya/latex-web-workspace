import { defineConfig, devices } from '@playwright/test';
import { WEB_ORIGIN } from './support/stack';

/**
 * One isolated stack (API + worker + Vite) per run, started by support/global-setup.ts.
 * Serial on purpose: the worker has a single global build slot and one editor lease per
 * project, so parallel specs would measure contention instead of behaviour.
 */
/**
 * Device preset without its canned user agent: the descriptors hard-code a Windows UA, which makes
 * `navigator.userAgentData.platform` disagree with `navigator.platform` on a Mac host (the app reads
 * the former for Cmd vs Ctrl, CodeMirror the latter). Keep the real browser UA of the host instead.
 */
function desktop(name: 'Desktop Chrome' | 'Desktop Firefox' | 'Desktop Safari') {
  const { userAgent: _ua, ...rest } = devices[name];
  return { ...rest, viewport: { width: 1440, height: 900 } };
}

export default defineConfig({
  testDir: './specs',
  globalSetup: './support/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: process.env.E2E_REPORT_DIR ?? 'playwright-report' }]],
  // Overridable so several runs (different E2E_API_PORT/E2E_WEB_PORT) can coexist.
  outputDir: process.env.E2E_OUTPUT_DIR ?? './test-results',
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    { name: 'chromium', use: desktop('Desktop Chrome') },
    { name: 'firefox', use: desktop('Desktop Firefox') },
    { name: 'webkit', use: desktop('Desktop Safari') },
  ],
});
