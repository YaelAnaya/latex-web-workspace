import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@latexws/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitStatus } from '@/lib/api-contract';
import { CommitForm } from './CommitForm';

let post = vi.fn();
vi.mock('@/lib/api', () => ({
  api: { typed: { POST: (...args: unknown[]) => post(...args), GET: vi.fn() } },
  projectPath: (id: string, suffix = '') => `/api/v1/projects/${id}${suffix}`,
}));

const status: GitStatus = {
  repository: true,
  parentRepository: false,
  branch: 'main',
  head: 'abc',
  detached: false,
  initial: false,
  operation: null,
  staged: [{ path: 'main.tex', kind: 'modified', submodule: false }],
  unstaged: [],
  untracked: [],
  conflicted: [],
  truncated: false,
  statusToken: 'token-1',
  canCommit: true,
  blockedReason: null,
  dirtyPaths: [],
  identity: { name: 'Ada', email: 'ada@example.org' },
};

const summary = { hash: 'h'.repeat(40), shortHash: 'hhhhhhh', authorName: 'Ada', authorEmail: 'ada@example.org', authoredAt: '2026-01-01T00:00:00Z', subject: 'msg', parents: [] };

function setup(overrides: Partial<GitStatus> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CommitForm projectId="p1" status={{ ...status, ...overrides }} />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), client };
}

const commitButton = () => screen.getByRole('button', { name: 'Hacer commit' });
const messageBox = () => screen.getByRole('textbox', { name: 'Mensaje del commit' });

describe('CommitForm', () => {
  // A fresh mock per test: clearing/resetting a mock that later rejects makes Vitest report the rejection as an unhandled error.
  beforeEach(() => {
    post = vi.fn();
  });

  it('keeps the button disabled until the message is non-empty', async () => {
    const { user } = setup();
    expect(commitButton()).toBeDisabled();
    await user.type(messageBox(), '   ');
    expect(commitButton()).toBeDisabled();
    await user.type(messageBox(), 'Fix');
    expect(commitButton()).toBeEnabled();
  });

  it('disables the button when the status cannot commit or is blocked', () => {
    setup({ canCommit: false });
    expect(commitButton()).toBeDisabled();
  });

  it('is disabled while a blocked reason is present', async () => {
    const { user } = setup({ blockedReason: 'conflicts' });
    await user.type(messageBox(), 'Fix');
    expect(commitButton()).toBeDisabled();
  });

  it('warns softly when the first line is longer than 72 characters', async () => {
    const { user } = setup();
    await user.click(messageBox());
    await user.paste('a'.repeat(80));
    expect(screen.getByText(/La primera línea tiene 80 caracteres/)).toBeInTheDocument();
    expect(commitButton()).toBeEnabled();
  });

  it('sends the trimmed message with the reviewed status token and clears the message', async () => {
    post.mockResolvedValue({ data: { commit: summary, status: { ...status, staged: [], statusToken: null, canCommit: false } } });
    const { user } = setup();
    await user.type(messageBox(), '  Fix typo  ');
    await user.click(commitButton());
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).toMatchObject({ body: { message: 'Fix typo', expectedStatusToken: 'token-1', rememberIdentity: false } });
    await waitFor(() => expect(messageBox()).toHaveValue(''));
    expect(screen.getByRole('status')).toHaveTextContent('hhhhhhh');
  });

  it('asks for an identity first when none is configured', async () => {
    post.mockResolvedValue({ data: { commit: summary, status } });
    const { user } = setup({ identity: null });
    await user.type(messageBox(), 'First');
    await user.click(commitButton());
    expect(post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Hacer commit' }));
    expect(post).not.toHaveBeenCalled();
    expect(within(dialog).getAllByText('Este campo es obligatorio.')).toHaveLength(2);
    await user.type(within(dialog).getByLabelText('Nombre'), 'Ada');
    await user.type(within(dialog).getByLabelText('Correo electrónico'), 'ada@example.org');
    await user.click(within(dialog).getByRole('button', { name: 'Hacer commit' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).toMatchObject({
      body: { message: 'First', identity: { name: 'Ada', email: 'ada@example.org' }, rememberIdentity: true },
    });
  });

  it('keeps the message and demands a new review on GIT_STATUS_CHANGED', async () => {
    post.mockImplementation(async () => {
      throw new ApiError({ code: 'GIT_STATUS_CHANGED', status: 409, detail: 'changed', requestId: null, retryable: false });
    });
    const { user } = setup();
    await user.type(messageBox(), 'Keep me');
    await user.click(commitButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Revisa de nuevo/);
    expect(messageBox()).toHaveValue('Keep me');
    expect(commitButton()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Ya los he revisado' }));
    expect(commitButton()).toBeEnabled();
  });
});
