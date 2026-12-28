/** Perf-only helpers on top of the E2E support modules. */
import path from 'node:path';
import type { Page } from '@playwright/test';
import { registerProject, startBuild, uniqueName, waitForBuild, workspaceDir, type Build, type Project } from '../support/api';
import { expect, statusBar } from '../support/fixtures';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Writes a generated fixture into a unique folder of the projects root and registers it. */
export async function generatedProject(
  prefix: string,
  generate: (dir: string) => unknown,
  opts: { trusted?: boolean; settings?: Partial<Project['settings']> } = {},
): Promise<{ project: Project; dir: string; name: string }> {
  const name = uniqueName(prefix);
  const dir = path.join(workspaceDir(), name);
  generate(dir);
  const project = await registerProject(name, { trusted: opts.trusted ?? true, settings: { autoBuild: false, ...opts.settings } });
  return { project, dir, name };
}

export interface TimedBuild {
  build: Build;
  /** POST → terminal, measured by the client (includes queueing and result ingestion). */
  wallMs: number;
  /** `startedAt` → `finishedAt` as recorded by the API (worker execution). */
  runMs: number | null;
}

export function buildRunMs(build: Build): number | null {
  const started = typeof build.startedAt === 'string' ? Date.parse(build.startedAt) : NaN;
  const finished = typeof build.finishedAt === 'string' ? Date.parse(build.finishedAt) : NaN;
  return Number.isFinite(started) && Number.isFinite(finished) ? finished - started : null;
}

export async function timedBuild(projectId: string, timeoutMs = 300_000): Promise<TimedBuild> {
  const t0 = Date.now();
  const created = await startBuild(projectId);
  const build = await waitForBuild(projectId, created.id, timeoutMs);
  const wallMs = Date.now() - t0;
  expect(build.status, JSON.stringify(build)).toBe('succeeded');
  return { build, wallMs, runMs: buildRunMs(build) };
}

export async function waitTexlabReady(page: Page, timeout = 60_000): Promise<void> {
  await expect(statusBar(page)).toContainText('TexLab ready', { timeout });
}

/** Random-ish lowercase words and spaces, deterministic. */
export function typingText(length: number): string {
  const words = ['the', 'proof', 'follows', 'from', 'lemma', 'and', 'a', 'simple', 'induction', 'on', 'n', 'which', 'we', 'omit', 'here'];
  let out = '';
  let i = 0;
  while (out.length < length) out += `${words[(i++ * 7) % words.length]} `;
  return out.slice(0, length);
}
