import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FullConfig } from '@playwright/test';
import {
  API_ORIGIN,
  REPO,
  WEB_ORIGIN,
  WEB_PORT,
  currentApiPid,
  makeDirs,
  stackEnv,
  startApi,
  startProcess,
  stopAll,
  waitFor,
} from './stack';

/**
 * Starts the isolated stack once for the whole run and returns the teardown.
 *
 * Web modes (E2E_WEB_MODE):
 *  - `preview` (default): `vite build` into the temp dir, then `vite preview` (same proxy as
 *    dev). Avoids Vite dev's on-demand dependency optimisation, which reloads pages mid-test.
 *  - `dev`: the Vite dev server (faster to start, handy while iterating on the app).
 */
export default async function globalSetup(_config: FullConfig): Promise<() => Promise<void>> {
  const dirs = makeDirs();
  const env = stackEnv(dirs);
  const pids: number[] = [];
  const teardown = async () => {
    // A spec may have restarted the API (restartApi): stop whichever process is current.
    const api = currentApiPid(dirs);
    await stopAll(api && !pids.includes(api) ? [...pids, api] : pids);
    if (process.env.E2E_KEEP_TMP) {
      console.log(`[e2e] kept ${dirs.root}`);
    } else {
      fs.rmSync(dirs.root, { recursive: true, force: true });
    }
  };

  try {
    const mode = process.env.E2E_WEB_MODE ?? 'preview';
    const webDist = path.join(dirs.root, 'web-dist');
    if (mode === 'preview') {
      execFileSync('pnpm', ['--filter', '@latexws/web', 'exec', 'vite', 'build', '--outDir', webDist, '--emptyOutDir', '--logLevel', 'error'], {
        cwd: REPO,
        env,
        stdio: ['ignore', 'ignore', 'inherit'],
      });
    }

    const api = startApi(dirs);
    pids.push(api.pid!);
    await waitFor(`${API_ORIGIN}/api/v1/health`, 90_000);

    const worker = startProcess('worker', ['uv', 'run', 'latexws-worker', 'run'], env, dirs.logs);
    pids.push(worker.pid!);

    const webArgs =
      mode === 'preview'
        ? ['pnpm', '--filter', '@latexws/web', 'exec', 'vite', 'preview', '--outDir', webDist, '--port', String(WEB_PORT), '--strictPort']
        : ['pnpm', '--filter', '@latexws/web', 'exec', 'vite', '--port', String(WEB_PORT), '--strictPort'];
    const web = startProcess('web', webArgs, env, dirs.logs);
    pids.push(web.pid!);
    await waitFor(`${WEB_ORIGIN}/login`, 90_000);
    await waitFor(`${WEB_ORIGIN}/api/v1/health`, 30_000);

    const secret = fs.readFileSync(dirs.secretFile, 'utf8').trim();
    const res = await fetch(`${API_ORIGIN}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, label: 'e2e admin' }),
    });
    if (res.status !== 201) throw new Error(`bootstrap failed: HTTP ${res.status} ${await res.text()}`);
    const { token } = (await res.json()) as { token: string };

    // Visible to every test worker (Playwright forwards globalSetup's process.env).
    process.env.E2E_ROOT = dirs.root;
    process.env.E2E_WORKSPACE = dirs.workspace;
    process.env.E2E_ADMIN_TOKEN = token;
    process.env.E2E_LOGS = dirs.logs;
    console.log(`[e2e] stack up: api ${API_ORIGIN}, web ${WEB_ORIGIN} (${mode}), data ${dirs.root}`);
  } catch (error) {
    for (const name of ['api', 'worker', 'web']) {
      const log = path.join(dirs.logs, `${name}.log`);
      if (fs.existsSync(log)) console.error(`--- ${name}.log ---\n${fs.readFileSync(log, 'utf8').slice(-4000)}`);
    }
    process.env.E2E_KEEP_TMP = '1';
    await teardown();
    throw error;
  }
  return teardown;
}
