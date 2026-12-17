import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { EditorSession } from '@/features/editor/lib/editor-session';
import { BASE_HASH, callsOf, DIGEST, minutesFromNow, mockProposalApi, problem, PROJECT, proposal, summary, type ApiState } from '../test-fixtures';
import { ProposalsPanel } from './ProposalsPanel';

// Radix dialogs/tooltips need these browser APIs that jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

function setup(state: Partial<ApiState> = {}, session: EditorSession | null = null) {
  const detail = state.detail ?? proposal();
  const full: ApiState = { list: [summary(detail)], detail, diskHash: BASE_HASH, activity: [], ...state };
  const mocks = mockProposalApi(full);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EditorSessionContext value={session}>
          <ProposalsPanel projectId={PROJECT} />
        </EditorSessionContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
  render(ui);
  return { user: userEvent.setup(), client, state: full, ...mocks };
}

async function openDetail(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /Revisar propuesta de «main.tex»/ }));
  return screen.findByRole('dialog', { name: 'Revisar propuesta de parche' });
}

const approveButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Aprobar' });
const rejectButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Rechazar' });

function sessionWith(path: string, text: string, diskHash: string, edit?: string) {
  const session = new EditorSession();
  session.open({ path, text, diskHash });
  if (edit !== undefined) session.replaceContent({ path, text: edit }, { asBase: false });
  return session;
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe('ProposalsPanel list', () => {
  it('lists pending proposals with path, agent, status, diff stats and expiry countdown', async () => {
    const { get } = setup();
    const row = await screen.findByRole('button', { name: /Revisar propuesta de «main.tex»/ });
    expect(within(row).getByText('main.tex')).toBeInTheDocument();
    expect(within(row).getByText('por Agente (MCP) · thesis-agent')).toBeInTheDocument();
    expect(within(row).getByText('Pendiente')).toBeInTheDocument();
    expect(within(row).getByText('+1 −1')).toBeInTheDocument();
    expect(within(row).getByText(/caduca en 1[34]:\d\d/)).toBeInTheDocument();
    // The default view only asks for pending proposals.
    const listCall = callsOf(get).find(([url]) => url === '/api/v1/projects/{projectId}/proposals');
    expect((listCall![1] as { params: { query: { status: string[] } } }).params.query.status).toEqual(['pending']);
  });

  it('shows an empty state when nothing is pending', async () => {
    setup({ list: [] });
    expect(await screen.findByText('No hay propuestas pendientes')).toBeInTheDocument();
  });

  it('the "Todas" filter also lists decided proposals', async () => {
    const applied = summary({ id: 'prop-2', status: 'applied', path: 'chapters/intro.tex' });
    const { user } = setup({ list: [summary(), applied] });
    await screen.findByText('main.tex');
    expect(screen.queryByText('chapters/intro.tex')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Todas' }));
    expect(await screen.findByText('chapters/intro.tex')).toBeInTheDocument();
    expect(screen.getByText('Aplicada')).toBeInTheDocument();
  });

  it('shows a past-deadline pending proposal as expired', async () => {
    const stale = summary({ expiresAt: minutesFromNow(-2) });
    setup({ list: [stale] });
    // Pending filter asks the server, which still says pending: the row is relabelled.
    const row = await screen.findByRole('button', { name: /Revisar propuesta de «main.tex»/ });
    expect(within(row).getByText('Caducada')).toBeInTheDocument();
  });

  it('loads the audit activity only when its section is opened', async () => {
    const event = { id: 1, action: 'proposal.approve', outcome: 'success', clientKind: 'web', clientLabel: 'Ada', requestId: 'r', metadata: {}, createdAt: minutesFromNow(-3) };
    const { user, get } = setup({ activity: [event] });
    await screen.findByText('main.tex');
    expect(callsOf(get).some(([url]) => url === '/api/v1/projects/{projectId}/activity')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Actividad reciente' }));
    expect(await screen.findByText('proposal.approve')).toBeInTheDocument();
    expect(screen.getByText('Correcto')).toBeInTheDocument();
    expect(screen.getByText('por Web · Ada')).toBeInTheDocument();
  });
});

describe('cursor pagination', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => summary({ id: `prop-${i}`, path: `chapters/c${String(i).padStart(3, '0')}.tex` }));
  const event = (id: number) => ({ id, action: `action.${id}`, outcome: 'success', clientKind: 'web', clientLabel: 'Ada', requestId: `r${id}`, metadata: {}, createdAt: minutesFromNow(-id) });
  const proposalCalls = (get: ReturnType<typeof setup>['get']) =>
    callsOf(get)
      .filter(([url]) => url === '/api/v1/projects/{projectId}/proposals')
      .map(([, init]) => (init as { params: { query: { limit: number; cursor?: string } } }).params.query);

  it('shows a first page with limit <= 200 and "Cargar más" appends the next page by cursor', async () => {
    const { user, get } = setup({ list: many(120) });
    await screen.findByText('chapters/c000.tex');
    expect(screen.getAllByRole('button', { name: /Revisar propuesta/ })).toHaveLength(50);
    expect(screen.queryByText('chapters/c050.tex')).not.toBeInTheDocument();
    const first = proposalCalls(get)[0]!;
    expect(first.limit).toBeLessThanOrEqual(200);
    expect(first.cursor).toBeUndefined();

    await user.click(screen.getByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByText('chapters/c050.tex')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Revisar propuesta/ })).toHaveLength(100);
    expect(proposalCalls(get).at(-1)).toMatchObject({ cursor: '50' });

    await user.click(screen.getByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByText('chapters/c119.tex')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Revisar propuesta/ })).toHaveLength(120);
    // Last page: no nextCursor, no button.
    expect(screen.queryByRole('button', { name: 'Cargar más' })).not.toBeInTheDocument();
  });

  it('has no "Cargar más" when everything fits in one page', async () => {
    setup({ list: many(3) });
    await screen.findByText('chapters/c000.tex');
    expect(screen.queryByRole('button', { name: 'Cargar más' })).not.toBeInTheDocument();
  });

  it('keeps loaded rows and offers a retry when loading the next page fails', async () => {
    const { user, get } = setup({ list: many(60) });
    await screen.findByText('chapters/c000.tex');
    const original = get.getMockImplementation()!;
    get.mockImplementationOnce(() => Promise.reject(new Error('network')));
    await user.click(screen.getByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByText('No se pudo cargar más.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Revisar propuesta/ })).toHaveLength(50);
    get.mockImplementation(original);
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('chapters/c059.tex')).toBeInTheDocument();
  });

  it('paginates the activity log the same way', async () => {
    const { user, get } = setup({ activity: Array.from({ length: 70 }, (_, i) => event(i + 1)) });
    await screen.findByText('main.tex');
    await user.click(screen.getByRole('button', { name: 'Actividad reciente' }));
    expect(await screen.findByText('action.1')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').filter((li) => li.textContent?.startsWith('action.'))).toHaveLength(50);
    const activityCalls = () => callsOf(get).filter(([url]) => url === '/api/v1/projects/{projectId}/activity').map(([, init]) => (init as { params: { query: { limit: number; cursor?: string } } }).params.query);
    expect(activityCalls()[0]!.limit).toBeLessThanOrEqual(200);

    await user.click(screen.getByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByText('action.70')).toBeInTheDocument();
    expect(activityCalls().at(-1)).toMatchObject({ cursor: '50' });
    expect(screen.queryByRole('button', { name: 'Cargar más' })).not.toBeInTheDocument();
  });
});

describe('ProposalDialog', () => {
  it('shows exact path, actor, hashes and the diff', async () => {
    const { user } = setup();
    const dialog = await openDetail(user);
    expect(within(dialog).getByText('main.tex')).toBeInTheDocument();
    expect(within(dialog).getByText(/thesis-agent/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('proposal-base-hash')).toHaveTextContent(BASE_HASH);
    expect(within(dialog).getByTestId('proposal-digest')).toHaveTextContent(DIGEST);
    expect(within(dialog).getByText('Hello, world')).toBeInTheDocument();
    expect(dialog.querySelectorAll('[data-line="add"]')).toHaveLength(1);
    expect(dialog.querySelectorAll('[data-line="del"]')).toHaveLength(1);
    expect(approveButton(dialog)).toBeEnabled();
    expect(rejectButton(dialog)).toBeEnabled();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('approves with exactly the digest and base hash on screen', async () => {
    const { user, post, state } = setup();
    post.mockResolvedValue({ data: { ...state.detail, status: 'approved' }, response: new Response() } as never);
    const dialog = await openDetail(user);
    await user.click(approveButton(dialog));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith('/api/v1/projects/{projectId}/proposals/{proposalId}/approve', {
      params: { path: { projectId: PROJECT, proposalId: 'prop-1' } },
      body: { digest: DIGEST, baseHash: BASE_HASH },
    });
  });

  it('shows the approved status afterwards and closes the decision buttons', async () => {
    const { user, post, state } = setup();
    const approved = { ...state.detail, status: 'approved' as const, approvedByKind: 'web' as const, approvedByLabel: null };
    post.mockResolvedValue({ data: approved, response: new Response() } as never);
    const dialog = await openDetail(user);
    await user.click(approveButton(dialog));
    expect(await within(dialog).findByText('Aprobada')).toBeInTheDocument();
    expect(approveButton(dialog)).toBeDisabled();
    expect(rejectButton(dialog)).toBeDisabled();
    expect(within(dialog).getByRole('status')).toHaveTextContent(/El agente puede aplicarla/);
  });

  it('explains a digest mismatch and keeps the dialog open', async () => {
    const { user, post } = setup();
    post.mockRejectedValue(problem('PROPOSAL_DIGEST_MISMATCH', 409));
    const dialog = await openDetail(user);
    await user.click(approveButton(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/La propuesta cambió mientras la revisabas/);
  });

  it('warns when the open buffer has unsaved changes', async () => {
    const session = sessionWith('main.tex', 'Hello', BASE_HASH, 'Hello (edited)');
    const { user } = setup({}, session);
    const dialog = await openDetail(user);
    expect(await within(dialog).findByText(/Tienes cambios sin guardar en este archivo/)).toBeInTheDocument();
  });

  it('warns when the open buffer is based on another version', async () => {
    const session = sessionWith('main.tex', 'Hello', 'c'.repeat(64));
    const { user } = setup({}, session);
    const dialog = await openDetail(user);
    expect(await within(dialog).findByText(/parte de otra versión del archivo/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Tienes cambios sin guardar/)).not.toBeInTheDocument();
  });

  it('warns when the file on disk no longer matches the base hash', async () => {
    const { user } = setup({ diskHash: 'e'.repeat(64) });
    const dialog = await openDetail(user);
    expect(await within(dialog).findByText(/El archivo en disco cambió/)).toBeInTheDocument();
  });

  it('does not warn for a clean buffer on the same version', async () => {
    const session = sessionWith('main.tex', 'Hello', BASE_HASH);
    const { user, get } = setup({}, session);
    const dialog = await openDetail(user);
    await waitFor(() => expect(callsOf(get).some(([url]) => url === '/api/v1/projects/{projectId}/files/manifest')).toBe(true));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for confirmation before rejecting', async () => {
    const { user, post, state } = setup();
    post.mockResolvedValue({ data: { ...state.detail, status: 'rejected', unifiedDiff: null }, response: new Response() } as never);
    const dialog = await openDetail(user);
    await user.click(rejectButton(dialog));
    const confirm = await screen.findByRole('alertdialog', { name: '¿Rechazar esta propuesta?' });
    expect(post).not.toHaveBeenCalled();

    // Cancel: nothing is sent.
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(post).not.toHaveBeenCalled();

    await user.click(rejectButton(dialog));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Rechazar propuesta' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith('/api/v1/projects/{projectId}/proposals/{proposalId}/reject', { params: { path: { projectId: PROJECT, proposalId: 'prop-1' } } });
    expect(await within(dialog).findByText('Rechazada')).toBeInTheDocument();
  });

  it('disables both actions once the deadline passed', async () => {
    const { user, post } = setup({ detail: proposal({ expiresAt: minutesFromNow(-1) }) });
    const dialog = await openDetail(user);
    expect(within(dialog).getByText('Caducada')).toBeInTheDocument();
    expect(approveButton(dialog)).toBeDisabled();
    expect(rejectButton(dialog)).toBeDisabled();
    await user.click(approveButton(dialog));
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['applied', /Aplicada\./],
    ['rejected', /Rechazada\. No se escribió nada/],
    ['expired', /Caducó sin aplicarse/],
    ['conflict', /No se pudo aplicar/],
    ['interrupted', /interrumpió/],
    ['applying', /aplicando ahora mismo/],
  ] as const)('terminal or in-flight status %s disables the actions and explains it', async (status, hint) => {
    const detail = proposal({ status, unifiedDiff: status === 'rejected' || status === 'expired' ? null : proposal().unifiedDiff });
    const { user } = setup({ detail, list: [summary(detail)] });
    await user.click(await screen.findByRole('button', { name: 'Todas' }));
    const dialog = await openDetail(user);
    expect(approveButton(dialog)).toBeDisabled();
    expect(rejectButton(dialog)).toBeDisabled();
    expect(within(dialog).getByRole('status')).toHaveTextContent(hint);
  });

  it('says so when the content was purged', async () => {
    const detail = proposal({ status: 'rejected', unifiedDiff: null });
    const { user } = setup({ detail, list: [summary(detail)] });
    await user.click(await screen.findByRole('button', { name: 'Todas' }));
    const dialog = await openDetail(user);
    expect(within(dialog).getByText(/ya no está disponible/)).toBeInTheDocument();
  });

  it('counts down while open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
    try {
      const detail = proposal({ expiresAt: new Date(Date.now() + 65_000).toISOString() });
      const { user } = setup({ detail, list: [summary(detail)] });
      const dialog = await (async () => {
        await user.click(await screen.findByRole('button', { name: /Revisar propuesta/ }));
        return screen.findByRole('dialog');
      })();
      expect(within(dialog).getByText(/Para decidir: 1:0\d/)).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(66_000);
      });
      expect(within(dialog).getByText('Caducada')).toBeInTheDocument();
      expect(approveButton(dialog)).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ProposalsPanel states', () => {
  const LIST_URL = '/api/v1/projects/{projectId}/proposals';

  afterEach(() => vi.useRealTimers());

  it('shows an inline error with Retry that refetches the list and recovers', async () => {
    const { get, user } = setup();
    // The first render already succeeded: break the list, then refresh through the panel header.
    const original = get.getMockImplementation()! as unknown as (url: string, init: unknown) => Promise<unknown>;
    await screen.findByRole('button', { name: /Revisar propuesta de «main.tex»/ });
    get.mockImplementation(((url: string, init: unknown) => (url === LIST_URL ? Promise.reject(problem('X', 400)) : original(url, init))) as never);
    await user.click(screen.getByRole('button', { name: 'Actualizar propuestas' }));
    // The cached rows stay below the error.
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('No se pudieron cargar las propuestas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Revisar propuesta de «main.tex»/ })).toBeInTheDocument();
    get.mockImplementation(original as never);
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  /** Renders the panel against an API whose list endpoint is replaced by `list`. */
  function renderWithList(list: () => Promise<unknown>) {
    const full: ApiState = { list: [], detail: proposal(), diskHash: BASE_HASH, activity: [] };
    const { get } = mockProposalApi(full);
    const original = get.getMockImplementation()! as unknown as (url: string, init: unknown) => Promise<unknown>;
    get.mockImplementation(((url: string, init: unknown) => (url === LIST_URL ? list() : original(url, init))) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EditorSessionContext value={null}>
            <ProposalsPanel projectId={PROJECT} />
          </EditorSessionContext>
        </TooltipProvider>
      </QueryClientProvider>,
    );
  }

  it('shows the error alone when nothing was loaded yet', async () => {
    renderWithList(() => Promise.reject(problem('X', 400)));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('No se pudieron cargar las propuestas')).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: 'Reintentar' })).toBeEnabled();
    expect(screen.queryByRole('list', { name: 'Propuestas del agente' })).not.toBeInTheDocument();
  });

  it('shows the illustrated empty state; "Ver todas" switches to the full list', async () => {
    const { user, get } = setup({ list: [] });
    expect(await screen.findByText('No hay propuestas pendientes')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ver todas' }));
    expect(await screen.findByText('Aún no hay propuestas')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ver todas' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Todas' })).toHaveAttribute('aria-pressed', 'true');
    expect(callsOf(get).filter(([url]) => url === LIST_URL).length).toBeGreaterThanOrEqual(2);
  });

  it('shows a skeleton, only after 150 ms, while the list loads', () => {
    vi.useFakeTimers();
    renderWithList(() => new Promise(() => undefined));
    const loading = screen.getByRole('status', { name: 'Cargando…' });
    expect(loading).toBeEmptyDOMElement();
    act(() => void vi.advanceTimersByTime(200));
    expect(loading).not.toBeEmptyDOMElement();
  });
});
