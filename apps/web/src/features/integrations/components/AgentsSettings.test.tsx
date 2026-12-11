import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { AgentsSettings } from './AgentsSettings';

const projects = [
  { id: 'p1', rootRelativePath: 'tesis', displayName: 'Tesis', trusted: true, lastOpenedAt: '2026-12-01T00:00:00Z' },
  { id: 'p2', rootRelativePath: 'papers/mi articulo', displayName: 'Artículo', trusted: false, lastOpenedAt: '2026-11-01T00:00:00Z' },
];

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

function setup(items: unknown[] = projects) {
  const get = vi.spyOn(api.typed, 'GET').mockImplementation(((url: string) => {
    if (url === '/api/v1/projects') return Promise.resolve(ok({ items, nextCursor: null }));
    return Promise.reject(new Error(`unexpected GET ${url}`));
  }) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AgentsSettings />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), get };
}

afterEach(() => vi.restoreAllMocks());

const command = () => screen.getByTestId('mcp-command').textContent;
const config = () => JSON.parse(screen.getByTestId('mcp-config').textContent!) as { mcpServers: Record<string, { command: string; args: string[] }> };

describe('AgentsSettings', () => {
  it('is read-only by default and generates the command and MCP config for the first project', async () => {
    setup();
    expect(await screen.findByRole('combobox', { name: 'Proyecto' })).toHaveValue('p1');
    for (const name of [/Proponer parches/, /Aplicar parches aprobados/, /Iniciar\/cancelar compilaciones/, /Leer el estado de Git/]) {
      expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
    }
    expect(command()).toBe('latexws-mcp --project tesis');
    expect(config()).toEqual({ mcpServers: { 'latex-workspace': { command: 'latexws-mcp', args: ['--project', 'tesis'] } } });
  });

  it('only enables "apply" once "propose" is checked, and clears it when propose is unchecked', async () => {
    const { user } = setup();
    const apply = await screen.findByRole('checkbox', { name: /Aplicar parches aprobados/ });
    const propose = screen.getByRole('checkbox', { name: /Proponer parches/ });
    expect(apply).toBeDisabled();

    await user.click(propose);
    expect(apply).toBeEnabled();
    await user.click(apply);
    expect(command()).toBe('latexws-mcp --project tesis --allow-propose --allow-apply');

    await user.click(propose);
    expect(apply).toBeDisabled();
    expect(apply).not.toBeChecked();
    expect(command()).toBe('latexws-mcp --project tesis');
  });

  it('adds the build and git flags and follows the selected project (quoting for the shell only)', async () => {
    const { user } = setup();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Proyecto' }), 'p2');
    await user.click(screen.getByRole('checkbox', { name: /Iniciar\/cancelar compilaciones/ }));
    await user.click(screen.getByRole('checkbox', { name: /Leer el estado de Git/ }));
    expect(command()).toBe("latexws-mcp --project 'papers/mi articulo' --allow-build --allow-git-read");
    expect(config().mcpServers['latex-workspace']!.args).toEqual(['--project', 'papers/mi articulo', '--allow-build', '--allow-git-read']);
  });

  it('copies the command and the configuration', async () => {
    const { user } = setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(await screen.findByRole('button', { name: 'Copiar comando' }));
    expect(writeText).toHaveBeenLastCalledWith('latexws-mcp --project tesis');
    await user.click(screen.getByRole('button', { name: 'Copiar configuración' }));
    expect(JSON.parse(writeText.mock.calls.at(-1)![0])).toMatchObject({ mcpServers: { 'latex-workspace': { command: 'latexws-mcp' } } });
  });

  it('explains that no tokens exist and states the honest limitation', async () => {
    setup();
    const note = (await screen.findByText('Cómo funciona el acceso')).closest('[role="alert"], [data-slot="alert"]') as HTMLElement;
    expect(within(note).getByText(/No hacen falta tokens/)).toBeInTheDocument();
    expect(within(note).getByText(/latexws proposal approve/)).toBeInTheDocument();
    expect(within(note).getByText(/acceso a la terminal puede llamar directamente a la API local/)).toBeInTheDocument();
  });

  it('shows an empty state without projects', async () => {
    setup([]);
    expect(await screen.findByText('Sin proyectos')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-command')).not.toBeInTheDocument();
  });
});
