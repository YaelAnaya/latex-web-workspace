/**
 * Isolated E2E stack: API + build worker + Vite, all pointed at a fresh temp directory
 * (never the developer's `.data`). Ports default to 8011 (API) and 5183 (Vite).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REPO = path.resolve(import.meta.dirname, '..', '..', '..');
export const API_PORT = Number(process.env.E2E_API_PORT ?? 8011);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5183);
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;

export interface StackDirs {
  root: string;
  workspace: string;
  state: string;
  artifacts: string;
  requests: string;
  results: string;
  jobs: string;
  secretFile: string;
  logs: string;
}

export function makeDirs(): StackDirs {
  // realpath: macOS's tmpdir is a /var → /private/var symlink; the API resolves real paths.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'latexws-e2e-')));
  const dirs = dirsFor(root);
  for (const [key, dir] of Object.entries(dirs)) {
    if (key === 'root' || key === 'secretFile') continue;
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.dirname(dirs.secretFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(dirs.secretFile, `${crypto.randomBytes(32).toString('base64url')}\n`, { mode: 0o600 });
  return dirs;
}

/** Directory layout of a stack rooted at `root` (see makeDirs). */
export function dirsFor(root: string): StackDirs {
  return {
    root,
    workspace: path.join(root, 'workspace'),
    state: path.join(root, 'state'),
    artifacts: path.join(root, 'artifacts'),
    requests: path.join(root, 'requests'),
    results: path.join(root, 'results'),
    jobs: path.join(root, 'jobs'),
    secretFile: path.join(root, 'secrets', 'bootstrap.secret'),
    logs: path.join(root, 'logs'),
  };
}

export function stackEnv(dirs: StackDirs): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LATEXWS_DEV_MODE: 'true',
    LATEXWS_PORT: String(API_PORT),
    LATEXWS_HOST: '127.0.0.1',
    LATEXWS_WORKSPACE_DIR: dirs.workspace,
    LATEXWS_STATE_DIR: dirs.state,
    LATEXWS_ARTIFACTS_DIR: dirs.artifacts,
    LATEXWS_REQUESTS_DIR: dirs.requests,
    LATEXWS_RESULTS_DIR: dirs.results,
    LATEXWS_JOBS_DIR: dirs.jobs,
    LATEXWS_BOOTSTRAP_FILE: dirs.secretFile,
    LATEXWS_ALLOWED_HOSTS: [
      `127.0.0.1:${API_PORT}`,
      `localhost:${API_PORT}`,
      `127.0.0.1:${WEB_PORT}`,
      `localhost:${WEB_PORT}`,
    ].join(','),
    LATEXWS_ALLOWED_ORIGINS: [WEB_ORIGIN, `http://localhost:${WEB_PORT}`].join(','),
    LATEXWS_API_URL: API_ORIGIN, // read by apps/web/vite.config.ts (proxy target)
    PYTHONUNBUFFERED: '1',
  };
  const texlab = path.join(REPO, '.data', 'bin', 'texlab');
  if (fs.existsSync(texlab)) env.LATEXWS_TEXLAB_PATH = texlab;
  const texBin = '/Library/TeX/texbin';
  if (!env.LATEXWS_TEX_BIN_DIR && fs.existsSync(path.join(texBin, 'latexmk'))) env.LATEXWS_TEX_BIN_DIR = texBin;
  return env;
}

export function startProcess(name: string, argv: string[], env: NodeJS.ProcessEnv, logDir: string): ChildProcess {
  const out = fs.openSync(path.join(logDir, `${name}.log`), 'a');
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd: REPO,
    env,
    stdio: ['ignore', out, out],
    detached: true, // own process group → teardown kills the whole tree
  });
  child.unref();
  return child;
}

export function killGroup(pid: number | undefined, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    /* already gone */
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function stopAll(pids: number[]): Promise<void> {
  for (const pid of pids) killGroup(pid, 'SIGTERM');
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && pids.some(alive)) await new Promise((r) => setTimeout(r, 100));
  for (const pid of pids) if (alive(pid)) killGroup(pid, 'SIGKILL');
}

export async function waitFor(url: string, timeoutMs: number, ok: (status: number) => boolean = (s) => s === 200): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (ok(res.status)) return;
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = String(error);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${url} (${last})`);
}

/* ----------------------------- API process (restartable) ----------------------------- */

const apiPidFile = (dirs: StackDirs) => path.join(dirs.root, 'api.pid');

/** Starts the API and records its process group in `<root>/api.pid` (teardown and restarts read it). */
export function startApi(dirs: StackDirs): ChildProcess {
  const child = startProcess('api', ['uv', 'run', 'latexws-api', 'serve'], stackEnv(dirs), dirs.logs);
  fs.writeFileSync(apiPidFile(dirs), String(child.pid));
  return child;
}

export function currentApiPid(dirs: StackDirs): number | undefined {
  try {
    const pid = Number(fs.readFileSync(apiPidFile(dirs), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Restarts the API process (same state dir, same port) from a test: stops the current process
 * group, starts a new one and waits for health. Used to check FR-12 across a backend restart.
 */
export async function restartApi(): Promise<void> {
  const root = process.env.E2E_ROOT;
  if (!root) throw new Error('E2E_ROOT missing: globalSetup did not run');
  const dirs = dirsFor(root);
  const old = currentApiPid(dirs);
  if (old) await stopAll([old]);
  startApi(dirs);
  await waitFor(`${API_ORIGIN}/api/v1/health`, 90_000);
}
