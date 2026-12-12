import './perf/env';
import { defineConfig, devices } from '@playwright/test';
import { WEB_ORIGIN } from './support/stack';

/**
 * Performance measurements for the PRD §4 targets (NFR-01..04, build timings). Not part of
 * `pnpm test`, `pnpm test:e2e` or CI: numbers depend on the host. Run with
 * `pnpm --filter @latexws/e2e perf`; results land in `perf-results/results.json`
 * (see docs/PERFORMANCE.md).
 *
 * Same isolated stack as the E2E suite (support/global-setup.ts) on its own ports (perf/env.ts).
 * Chromium only, the full browser in new headless mode (`channel: 'chromium'`) rather than the
 * headless shell, so compositing and frame timing match a real Chrome window more closely.
 */
const { userAgent: _ua, ...chrome } = devices['Desktop Chrome'];

export default defineConfig({
  testDir: './perf/specs',
  testMatch: '*.perf.ts',
  globalSetup: './support/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  outputDir: process.env.E2E_OUTPUT_DIR,
  use: {
    ...chrome,
    channel: 'chromium',
    // Diagnostics only, e.g. PERF_CHROMIUM_ARGS=--disable-gpu to take GPU contention out of frame timing.
    launchOptions: { args: (process.env.PERF_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) },
    baseURL: WEB_ORIGIN,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
  },
  projects: [{ name: 'chromium-perf' }],
});
