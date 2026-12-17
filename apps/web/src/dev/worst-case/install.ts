/**
 * DEV ONLY — swaps API responses for a worst-case dataset at the fetch boundary (`?data=worst|empty|
 * one|huge`, kept in sessionStorage so in-app navigation keeps it). Real requests still go through
 * for everything not listed here, so the editor keeps working.
 */
import { toast } from '@/components/app/toast/toast-store';
import type { Project } from '@/lib/api-contract';
import { DATASETS, WORST_CASE, type Dataset } from './fixtures';

const KEY = 'pliego.dev.dataset';

export function currentDataset(): Dataset {
  const param = new URLSearchParams(window.location.search).get('data');
  if (param === 'demo') {
    sessionStorage.removeItem(KEY);
    return 'demo';
  }
  if (param && (DATASETS as readonly string[]).includes(param)) {
    sessionStorage.setItem(KEY, param);
    return param as Dataset;
  }
  const stored = sessionStorage.getItem(KEY);
  return stored && (DATASETS as readonly string[]).includes(stored) ? (stored as Dataset) : 'demo';
}

export function setDataset(dataset: Dataset) {
  const url = new URL(window.location.href);
  if (dataset === 'demo') {
    // Back to the real API: the toggle disappears until ?data= is used again.
    sessionStorage.removeItem(KEY);
    url.searchParams.delete('data');
  } else {
    sessionStorage.setItem(KEY, dataset);
    url.searchParams.set('data', dataset);
  }
  window.location.assign(url);
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

export function installWorstCase() {
  const dataset = currentDataset();
  if (dataset === 'demo') return;
  const data = WORST_CASE[dataset];
  const realFetch = window.fetch.bind(window);
  let realProjects: Promise<Project[]> | null = null;
  const loadReal = () =>
    (realProjects ??= realFetch('/api/v1/projects?status=all')
      .then((r) => r.json() as Promise<{ items: Project[] }>)
      .then((b) => b.items)
      .catch(() => []));
  const all = async () => data.projects(await loadReal());

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url, window.location.origin);
    if (req.method !== 'GET') return realFetch(input, init);
    const path = url.pathname;

    if (path === '/api/v1/projects') {
      const status = url.searchParams.get('status') ?? 'all';
      const wsId = url.searchParams.get('workspace');
      const items = (await all()).filter((p) => {
        if (wsId === 'none' ? !!p.workspaceId : wsId && p.workspaceId !== wsId) return false;
        if (status === 'active') return !p.archivedAt && !p.trashedAt;
        if (status === 'archived') return !!p.archivedAt && !p.trashedAt;
        if (status === 'trashed') return !!p.trashedAt;
        return true;
      });
      return json({ items, nextCursor: null });
    }
    const one = /^\/api\/v1\/projects\/([^/]+)$/.exec(path);
    if (one) {
      const found = (await all()).find((p) => p.id === one[1]);
      if (found) {
        // Real projects: keep the server's fields, only the worst-case name changes.
        const res = await realFetch(input, init);
        if (!res.ok) return json(found);
        return json({ ...(await res.json()), displayName: found.displayName });
      }
    }
    const diagnostics = /^\/api\/v1\/projects\/([^/]+)\/diagnostics$/.exec(path);
    if (diagnostics && url.searchParams.get('source') === 'build') {
      const list = (await all()).filter((p) => !p.archivedAt && !p.trashedAt);
      const index = list.findIndex((p) => p.id === diagnostics[1]);
      return json({ buildId: `wc-b-${dataset}`, items: index < 0 ? [] : data.diagnostics(index), stale: false });
    }
    if (path === '/api/v1/workspaces') return json({ items: data.workspaces });
    const workspace = /^\/api\/v1\/workspaces\/([^/]+)$/.exec(path);
    if (workspace) {
      const found = data.workspaces.find((w) => w.id === workspace[1]);
      if (found) return json(found);
    }
    if (path === '/api/v1/health') return json({ status: 'ok', version: data.version, ready: true });
    return realFetch(input, init);
  };

  // Notices enter through toast(), exactly like the real ones (they land in the notification log).
  window.setTimeout(() => data.toasts.forEach((t) => toast(t)), 300);
}
