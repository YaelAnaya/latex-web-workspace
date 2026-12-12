import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { EditorSession } from '@/features/editor/lib/editor-session';
import { ProjectEventsManager, setEventsManagerFactory } from '@/features/workspace/lib/events';
import type { GitStatus } from '@/lib/api-contract';
import { socketFactory } from '@/test/fake-socket';
import { SourceControlPanel } from './SourceControlPanel';

const get = vi.fn();
vi.mock('@/lib/api', () => ({
  api: { typed: { POST: vi.fn(), GET: (...args: unknown[]) => get(...args) } },
  projectPath: (id: string, suffix = '') => `/api/v1/projects/${id}${suffix}`,
}));

// Radix needs these in jsdom.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const status: GitStatus = {
  repository: true,
  parentRepository: false,
  branch: 'main',
  head: 'abc',
  detached: false,
  initial: false,
  operation: null,
  staged: [],
  unstaged: [{ path: 'main.tex', kind: 'modified', submodule: false }],
  untracked: [],
  conflicted: [],
  truncated: false,
  statusToken: 'token-1',
  canCommit: true,
  blockedReason: null,
  dirtyPaths: [], // what the server knew at the last fetch
  identity: { name: 'Ada', email: 'ada@example.org' },
};

const HASH = 'a'.repeat(64);
const hint = (count: number) => `Git solo ve los archivos guardados. ${count} archivo(s) tienen cambios sin guardar en el editor.`;
const gitStatusCalls = () => get.mock.calls.filter(([url]) => url === '/api/v1/projects/{projectId}/git/status').length;

function setup(serverStatus: Partial<GitStatus> = {}) {
  const session = new EditorSession();
  session.open({ path: 'main.tex', text: 'hello', diskHash: HASH });
  get.mockImplementation((url: string) => {
    if (url === '/api/v1/projects/{projectId}/git/status') return Promise.resolve({ data: { ...status, ...serverStatus }, response: new Response() });
    return Promise.resolve({ data: { items: [] }, response: new Response() });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EditorSessionContext value={session}>
          <SourceControlPanel projectId="p1" />
        </EditorSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { session };
}

describe('SourceControlPanel unsaved-changes hint', () => {
  beforeEach(() => {
    get.mockReset();
    const sockets = socketFactory();
    setEventsManagerFactory((projectId) => new ProjectEventsManager({ projectId, url: 'ws://test/events', socketFactory: sockets.factory }));
  });
  afterEach(() => setEventsManagerFactory());

  it('follows buffers becoming dirty and clean without a Refresh or a new status request', async () => {
    const { session } = setup();
    expect(await screen.findByText('main.tex')).toBeInTheDocument();
    expect(screen.queryByText(/Git solo ve los archivos guardados/)).not.toBeInTheDocument();
    expect(gitStatusCalls()).toBe(1);

    act(() => session.replaceContent({ path: 'main.tex', text: 'hello, edited' }, { asBase: false })); // edit: dirty
    expect(await screen.findByText(hint(1))).toBeInTheDocument();
    expect(screen.getByText('Cambios sin guardar en el editor')).toBeInTheDocument(); // the row marker too

    act(() => session.markSaved('main.tex', 'b'.repeat(64), session.buildSaveRequest('main.tex')!.doc)); // saved: clean
    await vi.waitFor(() => expect(screen.queryByText(/Git solo ve los archivos guardados/)).not.toBeInTheDocument());
    expect(gitStatusCalls()).toBe(1); // never refetched
  });

  it('ignores a stale server dirtyPaths once the buffer is clean', async () => {
    setup({ dirtyPaths: ['main.tex'] });
    expect(await screen.findByText('main.tex')).toBeInTheDocument();
    expect(screen.queryByText(/Git solo ve los archivos guardados/)).not.toBeInTheDocument();
  });
});
