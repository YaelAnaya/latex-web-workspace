/** Percentiles and the JSON results file shared by every perf spec. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO } from '../support/stack';

export interface Summary {
  n: number;
  min: number;
  p50: number;
  p95: number;
  max: number;
  mean: number;
}

/** Nearest-rank percentile (no interpolation): p95 of 20 samples is the 19th smallest. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

const round = (value: number) => Math.round(value * 10) / 10;

export function summarize(samples: readonly number[]): Summary {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = sorted.reduce((sum, v) => sum + v, 0) / (sorted.length || 1);
  return {
    n: sorted.length,
    min: round(sorted[0] ?? Number.NaN),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    max: round(sorted.at(-1) ?? Number.NaN),
    mean: round(mean),
  };
}

export const RESULTS_FILE = process.env.PERF_RESULTS ?? path.join(REPO, 'tests', 'e2e', 'perf-results', 'results.json');

function sh(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

/** Host description recorded with every run (PRD §4: "measure on documented hardware"). */
export function hostInfo(browserVersion: string): Record<string, string | number> {
  const cpu = os.cpus()[0]?.model ?? 'unknown';
  const osVersion = process.platform === 'darwin' ? `macOS ${sh('sw_vers', ['-productVersion'])} (${sh('sw_vers', ['-buildVersion'])})` : `${os.type()} ${os.release()}`;
  return {
    cpu,
    cores: os.cpus().length,
    memoryGiB: Math.round(os.totalmem() / 1024 ** 3),
    // Other workloads skew every number: the 1-minute load average when this entry was written.
    loadAverage1m: Math.round(os.loadavg()[0]! * 10) / 10,
    os: osVersion,
    arch: process.arch,
    node: process.version,
    browser: `Chromium ${browserVersion}`,
    texlab: sh(path.join(REPO, '.data', 'bin', 'texlab'), ['--version']),
    latexmk: sh(process.env.LATEXWS_TEX_BIN_DIR ? path.join(process.env.LATEXWS_TEX_BIN_DIR, 'latexmk') : 'latexmk', ['-v']).split('\n').find((l) => l.includes('Latexmk')) ?? 'unknown',
    commit: sh('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD']),
    dirty: sh('git', ['-C', REPO, 'status', '--porcelain']) === '' ? 'no' : 'yes',
  };
}

/**
 * Merges `data` under `key` into the results file (one worker: no concurrent writers).
 * Each entry carries its own timestamp; the host block is refreshed on every write.
 */
export function record(key: string, data: Record<string, unknown>, browserVersion: string): void {
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
  let current: { host?: unknown; results?: Record<string, unknown> } = {};
  try {
    current = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8')) as typeof current;
  } catch {
    /* first write */
  }
  const results = { ...(current.results ?? {}), [key]: { measuredAt: new Date().toISOString(), ...data } };
  fs.writeFileSync(RESULTS_FILE, `${JSON.stringify({ host: hostInfo(browserVersion), results }, null, 2)}\n`);
  console.log(`[perf] ${key}: ${JSON.stringify(data, (k, v) => (k === 'samples' ? undefined : v))}`);
}
