import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import type { PrincipalInfo } from '@/lib/api-contract';
import { IntegrationsSettings } from './IntegrationsSettings';

// Radix dialogs need these browser APIs that jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

const SECRET = 'lwsx_SECRET_TOKEN_VALUE_0123456789';
const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const projects = [
  { id: 'p1', displayName: 'Tesis', lastOpenedAt: '2026-12-01T00:00:00Z' },
  { id: 'p2', displayName: 'Articulo', lastOpenedAt: '2026-11-01T00:00:00Z' },
];

const token = (overrides: Partial<PrincipalInfo> = {}): PrincipalInfo => ({
  id: 't1',
  kind: 'mcp',
  label: 'agente-tesis',
  projectId: 'p1',
  scopes: ['project:read', 'builds:read'],
  createdAt: iso(-1),
  expiresAt: iso(6),
  revokedAt: null,
  ...overrides,
});

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

function setup(tokens: PrincipalInfo[] = [token()]) {
  const state = { tokens };
  const get = vi.spyOn(api.typed, 'GET').mockImplementation(((url: string) => {
    if (url === '/api/v1/tokens') return Promise.resolve(ok({ items: state.tokens }));
    if (url === '/api/v1/projects') return Promise.resolve(ok({ items: projects, nextCursor: null }));
    return Promise.reject(new Error(`unexpected GET ${url}`));
  }) as never);
  const post = vi.spyOn(api.typed, 'POST').mockImplementation(((_url: string, init: { body: { label: string; kind: 'mcp' | 'cli'; scopes: PrincipalInfo['scopes']; projectId: string | null } }) =>
    Promise.resolve(
      ok({
        token: SECRET,
        principal: token({ id: 't2', label: init.body.label, kind: init.body.kind, scopes: init.body.scopes, projectId: init.body.projectId }),
      }),
    )) as never);
  const del = vi.spyOn(api.typed, 'DELETE').mockResolvedValue(ok(undefined));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntegrationsSettings />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), get, post, del, state };
}

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Crear token' }));
  return screen.findByRole('dialog', { name: 'Crear token' });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('token list', () => {
  it('shows label, kind, project, scopes, expiry, creation and revoked state', async () => {
    setup([token(), token({ id: 't3', label: 'viejo', revokedAt: iso(-1), kind: 'cli', projectId: null })]);
    const list = await screen.findByRole('list', { name: 'Tokens de acceso' });
    const [active, revoked] = within(list).getAllByRole('listitem');
    expect(within(active!).getByText('agente-tesis')).toBeInTheDocument();
    expect(within(active!).getByText('MCP')).toBeInTheDocument();
    expect(await within(active!).findByText('Tesis')).toBeInTheDocument();
    expect(within(active!).getByText('project:read')).toBeInTheDocument();
    expect(within(active!).getByText('builds:read')).toBeInTheDocument();
    expect(within(active!).getByText('Activo')).toBeInTheDocument();
    expect(within(active!).getByText('Caduca')).toBeInTheDocument();
    expect(within(active!).getByText('Creado')).toBeInTheDocument();
    expect(within(revoked!).getByText('Revocado')).toBeInTheDocument();
    expect(within(revoked!).getByText('Todos los proyectos')).toBeInTheDocument();
    // A revoked token cannot be revoked again.
    expect(within(revoked!).queryByRole('button', { name: /Revocar/ })).not.toBeInTheDocument();
  });

  it('shows an empty state without tokens', async () => {
    setup([]);
    expect(await screen.findByText('Sin tokens')).toBeInTheDocument();
  });

  it('asks for confirmation before revoking', async () => {
    const { user, del } = setup();
    await user.click(await screen.findByRole('button', { name: 'Revocar el token «agente-tesis»' }));
    const confirm = await screen.findByRole('alertdialog', { name: '¿Revocar «agente-tesis»?' });
    expect(del).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(del).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Revocar el token «agente-tesis»' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revocar token' }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    expect(del).toHaveBeenCalledWith('/api/v1/tokens/{tokenId}', { params: { path: { tokenId: 't1' } } });
  });
});

describe('create token', () => {
  it('defaults an MCP token to read-only scopes and never offers admin', async () => {
    const { user } = setup([]);
    const dialog = await openCreate(user);
    expect(within(dialog).getByRole('radio', { name: 'MCP (agente)' })).toBeChecked();
    const checked = within(dialog)
      .getAllByRole('checkbox')
      .filter((box) => box.getAttribute('aria-checked') === 'true')
      .map((box) => box.id.replace(/^.*-scope-/, ''));
    expect(checked.sort()).toEqual(['builds:read', 'project:read']);
    expect(within(dialog).getByRole('checkbox', { name: /Leer proyecto/ })).toBeDisabled();
    expect(within(dialog).getByRole('checkbox', { name: /Proponer parches/ })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Aplicar parches aprobados/ })).not.toBeChecked();
    expect(within(dialog).queryByRole('checkbox', { name: /Administrador/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: /Escribir archivos/ })).not.toBeInTheDocument();
    // Each scope explains itself.
    expect(within(dialog).getByText(/No se escribe nada hasta que tú apruebes/)).toBeInTheDocument();
  });

  it('requires a project for MCP tokens and sends nothing otherwise', async () => {
    const { user, post } = setup([]);
    const dialog = await openCreate(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'agente');
    await user.click(within(dialog).getByRole('button', { name: 'Crear token' }));
    expect(await within(dialog).findByText('Un token MCP debe estar limitado a un proyecto.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('requires a name', async () => {
    const { user, post } = setup([]);
    const dialog = await openCreate(user);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Proyecto' }), 'p1');
    await user.click(within(dialog).getByRole('button', { name: 'Crear token' }));
    expect(await within(dialog).findByText('Escribe un nombre.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('allows a CLI token without a project and offers the human-only scopes', async () => {
    const { user, post } = setup([]);
    const dialog = await openCreate(user);
    await user.click(within(dialog).getByRole('radio', { name: 'CLI (tú)' }));
    expect(within(dialog).getByRole('checkbox', { name: /Escribir archivos/ })).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'mi-cli');
    await user.click(within(dialog).getByRole('button', { name: 'Crear token' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]![1]).toMatchObject({ body: { kind: 'cli', projectId: null, scopes: ['project:read', 'builds:read'] } });
  });

  it('creates the token, shows the secret once with the MCP config and clears it on close', async () => {
    const { user, post } = setup([]);
    const dialog = await openCreate(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'Agente Tesis');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Proyecto' }), 'p1');
    await user.click(within(dialog).getByRole('checkbox', { name: /Proponer parches/ }));
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Validez' }), '1d');
    await user.click(within(dialog).getByRole('button', { name: 'Crear token' }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith('/api/v1/tokens', {
      body: { kind: 'mcp', label: 'Agente Tesis', scopes: ['project:read', 'builds:read', 'patches:propose'], projectId: 'p1', ttlSeconds: 86_400 },
    });

    const secret = await screen.findByRole('dialog', { name: 'Token creado' });
    expect(within(secret).getByTestId('token-secret')).toHaveValue(SECRET);
    expect(within(secret).getByText(/No volverá a mostrarse/)).toBeInTheDocument();

    // MCP config references a profile, not the secret.
    const config = within(secret).getByTestId('mcp-config');
    expect(JSON.parse(config.textContent!)).toEqual({
      mcpServers: { 'latex-workspace': { command: 'latexws-mcp', args: ['--profile', 'agente-tesis', '--transport', 'stdio'] } },
    });
    expect(config.textContent).not.toContain(SECRET);
    expect(within(secret).getByTestId('profile-command')).toHaveTextContent('pbpaste | latexws profile add agente-tesis --token-stdin');
    expect(within(secret).getByTestId('profile-command-portable').textContent).toContain('| latexws profile add agente-tesis --token-stdin');
    expect(within(secret).getByTestId('profile-command').textContent).not.toContain(SECRET);

    // The profile name drives both snippets.
    const profile = within(secret).getByRole('textbox', { name: 'Nombre del perfil' });
    await user.clear(profile);
    await user.type(profile, 'tesis');
    expect(within(secret).getByTestId('profile-command')).toHaveTextContent('pbpaste | latexws profile add tesis --token-stdin');
    expect(within(secret).getByTestId('mcp-config').textContent).toContain('"tesis"');

    // Never persisted in browser storage.
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain(SECRET);

    await user.click(within(secret).getByRole('button', { name: 'Listo, ya lo guardé' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Token creado' })).not.toBeInTheDocument());
    expect(document.body.textContent).not.toContain(SECRET);

    // Reopening the form starts again from read-only defaults, with no trace of the secret.
    const again = await openCreate(user);
    expect(within(again).getByRole('checkbox', { name: /Proponer parches/ })).not.toBeChecked();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('copies the token to the clipboard', async () => {
    const { user } = setup([]);
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const dialog = await openCreate(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Nombre' }), 'a');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Proyecto' }), 'p2');
    await user.click(within(dialog).getByRole('button', { name: 'Crear token' }));
    const secret = await screen.findByRole('dialog', { name: 'Token creado' });
    await user.click(within(secret).getByRole('button', { name: 'Copiar token' }));
    expect(writeText).toHaveBeenCalledWith(SECRET);
  });
});
