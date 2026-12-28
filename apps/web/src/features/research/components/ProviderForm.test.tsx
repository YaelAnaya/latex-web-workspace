import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import type { ResearchProvider } from '@/lib/api-contract';
import { ProviderSettings } from './ProviderForm';

// Radix checkboxes need ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
afterEach(() => vi.unstubAllGlobals());

const KEY = 'clave-secreta-123';

function setup(initial: ResearchProvider) {
  let saved = initial;
  const puts: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      if (req.method === 'PUT') {
        const body = (await req.json()) as Record<string, unknown>;
        puts.push(body);
        saved = { ...saved, enabled: body.enabled as boolean, hasKey: 'apiKey' in body ? body.apiKey !== null : saved.hasKey };
        return new Response(JSON.stringify(saved), { headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ items: [saved] }), { headers: { 'content-type': 'application/json' } });
    }),
  );
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ProviderSettings provider={initial.provider} />
    </QueryClientProvider>,
  );
  return puts;
}

it('saves the key with the permission, clears the field and removes the key', async () => {
  const puts = setup({ provider: 'ieee', enabled: false, hasKey: false, hasInstitutionToken: false });
  const user = userEvent.setup();
  const field = await screen.findByLabelText('Clave de API');
  const permission = screen.getByRole('checkbox', { name: /Tengo permiso para usar IEEE Xplore/ });
  expect(field).toHaveAttribute('type', 'password');
  expect(permission).toBeDisabled();
  expect(screen.queryByLabelText(/Token institucional/)).not.toBeInTheDocument();

  await user.type(field, KEY);
  await user.click(permission);
  await user.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(await screen.findByText('Activo.')).toBeInTheDocument();
  expect(field).toHaveValue('');
  await user.click(screen.getByRole('button', { name: 'Quitar clave' }));
  expect(await screen.findByText('Sin clave.')).toBeInTheDocument();
  expect(puts).toEqual([{ enabled: true, apiKey: KEY }, { enabled: false, apiKey: null }]);
});

it('switches a provider off without touching its stored key', async () => {
  const puts = setup({ provider: 'scopus', enabled: true, hasKey: true, hasInstitutionToken: true });
  const user = userEvent.setup();
  await user.click(await screen.findByRole('checkbox', { name: /Scopus/ }));
  await user.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(await screen.findByText('Clave guardada; sin activar.')).toBeInTheDocument();
  expect(puts).toEqual([{ enabled: false }]);
});
