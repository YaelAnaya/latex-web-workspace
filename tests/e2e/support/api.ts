/** Thin REST client for test setup (admin CLI token from globalSetup; talks to the API directly). */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { API_ORIGIN, REPO } from './stack';

export interface Project {
  id: string;
  rootRelativePath: string;
  displayName: string;
  trusted: boolean;
  settings: { rootTex: string | null; engine: string; autoBuild: boolean; autoSave: boolean; debounceMs: number; timeoutSeconds: number };
}

export interface Build {
  id: string;
  status: string;
  [key: string]: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    message: string,
  ) {
    super(message);
  }
}

export function adminToken(): string {
  const token = process.env.E2E_ADMIN_TOKEN;
  if (!token) throw new Error('E2E_ADMIN_TOKEN missing: globalSetup did not run');
  return token;
}

export function workspaceDir(): string {
  const dir = process.env.E2E_WORKSPACE;
  if (!dir) throw new Error('E2E_WORKSPACE missing: globalSetup did not run');
  return dir;
}

export async function api<T = unknown>(
  method: string,
  route: string,
  body?: unknown,
  opts: { token?: string; headers?: Record<string, string>; expect?: number[] } = {},
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${opts.token ?? adminToken()}`, ...opts.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API_ORIGIN}/api/v1${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  const ok = opts.expect ? opts.expect.includes(res.status) : res.ok;
  if (!ok) throw new ApiError(res.status, parsed, `${method} ${route} → HTTP ${res.status}: ${text.slice(0, 500)}`);
  return parsed as T;
}

/** Raw status for negative tests. */
export async function apiStatus(method: string, route: string, body?: unknown, token?: string): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token ?? adminToken()}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API_ORIGIN}/api/v1${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed };
}

export async function mintBrowserCode(ttlSeconds = 60): Promise<string> {
  const { code } = await api<{ code: string }>('POST', '/auth/browser-codes', { ttlSeconds });
  return code;
}

let counter = 0;
/** Unique, readable directory name per test. */
export function uniqueName(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}-${crypto.randomBytes(2).toString('hex')}`;
}

/** Copies tests/fixtures/projects/<fixture> into the isolated workspace; returns the absolute dir. */
export function copyFixture(fixture: 'thesis' | 'broken', dirName: string): string {
  const src = path.join(REPO, 'tests', 'fixtures', 'projects', fixture);
  const dest = path.join(workspaceDir(), dirName);
  fs.cpSync(src, dest, { recursive: true });
  return dest;
}

export async function registerProject(dirName: string, opts: { trusted?: boolean; displayName?: string; settings?: Partial<Project['settings']> } = {}): Promise<Project> {
  let project = await api<Project>('POST', '/projects', { rootRelativePath: dirName, displayName: opts.displayName ?? dirName });
  if (opts.settings) project = await api<Project>('PATCH', `/projects/${project.id}/settings`, opts.settings);
  if (opts.trusted) project = await api<Project>('PUT', `/projects/${project.id}/trust`, { trusted: true });
  return project;
}

/** Copy a fixture and register it (auto build off unless asked, so specs control builds). */
export async function fixtureProject(
  fixture: 'thesis' | 'broken',
  opts: { trusted?: boolean; settings?: Partial<Project['settings']> } = {},
): Promise<{ project: Project; dir: string; name: string }> {
  const name = uniqueName(fixture);
  const dir = copyFixture(fixture, name);
  const project = await registerProject(name, { trusted: opts.trusted, settings: { autoBuild: false, ...opts.settings } });
  return { project, dir, name };
}

export async function listBuilds(projectId: string): Promise<Build[]> {
  const { items } = await api<{ items: Build[] }>('GET', `/projects/${projectId}/builds?limit=50`);
  return items;
}

export async function getDocument(projectId: string, file: string): Promise<{ text: string; diskHash: string; eol: string; bom: boolean }> {
  return api('GET', `/projects/${projectId}/document?path=${encodeURIComponent(file)}`);
}

export async function startBuild(projectId: string): Promise<Build> {
  return api<Build>('POST', `/projects/${projectId}/builds`, { savedOnly: true }, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
}

export const TERMINAL_BUILD = new Set(['succeeded', 'failed', 'canceled', 'interrupted']);

export async function waitForBuild(projectId: string, buildId: string, timeoutMs = 90_000): Promise<Build> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const build = await api<Build>('GET', `/projects/${projectId}/builds/${buildId}`);
    if (TERMINAL_BUILD.has(build.status)) return build;
    if (Date.now() > deadline) throw new Error(`build ${buildId} still ${build.status}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
