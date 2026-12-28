/**
 * Thin REST client for test setup. There is no authentication: requests carry no Origin and no
 * client header, i.e. they look like the CLI on the same machine. Mutations declare JSON.
 */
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

export function workspaceDir(): string {
  const dir = process.env.E2E_WORKSPACE;
  if (!dir) throw new Error('E2E_WORKSPACE missing: globalSetup did not run');
  return dir;
}

export async function api<T = unknown>(
  method: string,
  route: string,
  body?: unknown,
  opts: { headers?: Record<string, string>; expect?: number[] } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...mutationHeaders(method), ...opts.headers };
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
export async function apiStatus(method: string, route: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { ...mutationHeaders(method), ...extraHeaders };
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

/** The API requires `Content-Type: application/json` on every mutation, even body-less ones. */
function mutationHeaders(method: string): Record<string, string> {
  return ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase()) ? {} : { 'Content-Type': 'application/json' };
}

/** Fixed per-suite id the "MCP adapter" sends (the real adapter uses one random UUID per process). */
export const MCP_CLIENT_ID = '7d0c2b1e-5a4f-4c53-9b8e-2f3a6d1c9e10';

/** Headers of an MCP agent: self-declared kind, per-process id and label (audit only, not auth). */
export const MCP_HEADERS: Record<string, string> = {
  'X-Latexws-Client': 'mcp',
  'X-Latexws-Client-Id': MCP_CLIENT_ID,
  'X-Latexws-Client-Label': 'e2e agent',
};

let counter = 0;
/** Unique, readable directory name per test. */
export function uniqueName(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}-${crypto.randomBytes(2).toString('hex')}`;
}

/** Copies tests/fixtures/projects/<fixture> into the isolated projects root; returns the absolute dir. */
export function copyFixture(fixture: 'thesis' | 'broken', dirName: string): string {
  const src = path.join(REPO, 'tests', 'fixtures', 'projects', fixture);
  const dest = path.join(workspaceDir(), dirName);
  fs.cpSync(src, dest, { recursive: true });
  return dest;
}

export async function registerProject(dirName: string, opts: { trusted?: boolean; displayName?: string; settings?: Partial<Project['settings']> } = {}): Promise<Project> {
  let project = await api<Project>('POST', '/projects', { rootRelativePath: dirName, displayName: opts.displayName ?? dirName });
  // New projects save automatically; specs control when files are written unless they ask otherwise.
  project = await api<Project>('PATCH', `/projects/${project.id}/settings`, { autoSave: false, ...opts.settings });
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

/** Empties the reference library, which every project of the run shares. */
export async function clearLibrary(): Promise<void> {
  for (;;) {
    const page = await api<{ items: { id: string }[] }>('GET', '/library/references?limit=200');
    if (page.items.length === 0) return;
    for (const reference of page.items) await api('DELETE', `/library/references/${reference.id}`);
  }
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
