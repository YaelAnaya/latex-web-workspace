import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@latexws/api-client';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { EditorSession } from '@/features/editor/lib/editor-session';
import { api } from '@/lib/api';
import { ProjectEventsManager, setEventsManagerFactory } from '@/features/editor-shell/lib/events';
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

describe('SourceControlPanel states', () => {
  const STATUS_URL = '/api/v1/projects/{projectId}/git/status';
  const LOG_URL = '/api/v1/projects/{projectId}/git/log';
  const failure = () => new ApiError({ code: 'GIT_FAILED', status: 400, detail: 'boom', requestId: null, retryable: false });

  beforeEach(() => {
    get.mockReset();
    vi.mocked(api.typed.POST).mockReset();
    const sockets = socketFactory();
    setEventsManagerFactory((projectId) => new ProjectEventsManager({ projectId, url: 'ws://test/events', socketFactory: sockets.factory }));
  });
  afterEach(() => {
    setEventsManagerFactory();
    vi.useRealTimers();
  });

  function renderPanel() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EditorSessionContext value={new EditorSession()}>
            <SourceControlPanel projectId="p1" />
          </EditorSessionContext>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return userEvent.setup();
  }

  it('shows an inline error with Retry that refetches the status and recovers', async () => {
    let calls = 0;
    get.mockImplementation((url: string) => {
      if (url !== STATUS_URL) return Promise.resolve({ data: { items: [] }, response: new Response() });
      calls += 1;
      return calls === 1 ? Promise.reject(failure()) : Promise.resolve({ data: status, response: new Response() });
    });
    const user = renderPanel();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('No se pudo leer el estado de Git.')).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('main.tex')).toBeInTheDocument();
    expect(calls).toBe(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a skeleton (after 150 ms) while the status loads', () => {
    vi.useFakeTimers();
    get.mockImplementation(() => new Promise(() => undefined));
    renderPanel();
    const loading = screen.getByRole('status', { name: 'Cargando…' });
    expect(loading).toBeEmptyDOMElement();
    act(() => void vi.advanceTimersByTime(200));
    expect(loading).not.toBeEmptyDOMElement();
  });

  it('shows the illustrated "no repository" state whose Initialize action calls the API', async () => {
    get.mockImplementation((url: string) => Promise.resolve({ data: url === STATUS_URL ? { ...status, repository: false } : { items: [] }, response: new Response() }));
    vi.mocked(api.typed.POST).mockResolvedValue({ data: status, response: new Response() } as never);
    const user = renderPanel();
    expect(await screen.findByText('No hay repositorio Git')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Inicializar repositorio' }));
    expect(api.typed.POST).toHaveBeenCalledWith('/api/v1/projects/{projectId}/git/init', expect.anything());
  });

  it('disables Initialize when a parent repository already tracks the folder', async () => {
    get.mockImplementation((url: string) => Promise.resolve({ data: url === STATUS_URL ? { ...status, repository: false, parentRepository: true } : { items: [] }, response: new Response() }));
    renderPanel();
    expect(await screen.findByRole('button', { name: 'Inicializar repositorio' })).toBeDisabled();
  });

  describe('history', () => {
    it('shows the illustrated empty state when there are no commits', async () => {
      get.mockImplementation((url: string) => Promise.resolve({ data: url === STATUS_URL ? status : { items: [] }, response: new Response() }));
      const user = renderPanel();
      await screen.findByText('main.tex');
      await user.click(screen.getByRole('button', { name: 'Historial' }));
      expect(screen.getByText('Aún no hay commits.')).toBeVisible();
    });

    it('shows an inline error with Retry that refetches the log', async () => {
      let logCalls = 0;
      get.mockImplementation((url: string) => {
        if (url === STATUS_URL) return Promise.resolve({ data: status, response: new Response() });
        if (url === LOG_URL) {
          logCalls += 1;
          return Promise.reject(failure());
        }
        return Promise.resolve({ data: { items: [] }, response: new Response() });
      });
      const user = renderPanel();
      await screen.findByText('main.tex');
      await user.click(screen.getByRole('button', { name: 'Historial' }));
      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText('No se pudo cargar el historial.')).toBeInTheDocument();
      await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
      await vi.waitFor(() => expect(logCalls).toBe(2));
    });
  });
});
