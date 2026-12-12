import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { EditorSession } from '@/features/editor/lib/editor-session';
import type { FileEntry } from '@/lib/api-contract';
import { Explorer } from './Explorer';

const mocks = vi.hoisted(() => ({ rename: vi.fn(), files: [] as unknown[] }));

vi.mock('../api', () => ({
  assetUrl: (projectId: string, path: string) => `/assets/${projectId}/${path}`,
  fetchManifest: vi.fn(),
  useCreateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateTextFile: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRenameEntry: () => ({ mutateAsync: mocks.rename, isPending: false }),
  useFileList: (_projectId: string, dir: string) => ({
    data: dir === '' ? mocks.files : [],
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

// Radix dialogs/menus need browser APIs that jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

const file = (path: string): FileEntry => ({ path, name: path.slice(path.lastIndexOf('/') + 1), kind: 'file', textual: true }) as FileEntry;
const HASH = 'a'.repeat(64);

function setup(options: { dirty: string[]; clean?: string[]; onSaveBuffers?: (paths: string[]) => Promise<string[]> }) {
  mocks.files = [file('main.tex'), file('intro.tex')];
  const session = new EditorSession();
  for (const path of [...options.dirty, ...(options.clean ?? [])]) session.open({ path, text: 'x', diskHash: HASH });
  for (const path of options.dirty) session.replaceContent({ path, text: 'x edited' }, { asBase: false });
  const notify = vi.fn();
  const onSaveBuffers = options.onSaveBuffers ?? vi.fn(async () => [] as string[]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EditorSessionContext value={session}>
          <Explorer projectId="p1" onOpenFile={vi.fn()} notify={notify} onSaveBuffers={onSaveBuffers} />
        </EditorSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), session, notify, onSaveBuffers };
}

async function openRename(user: ReturnType<typeof userEvent.setup>, name: string, to: string) {
  const row = screen.getByRole('treeitem', { name: new RegExp(name) });
  row.focus();
  await user.keyboard('{F2}');
  const dialog = await screen.findByRole('dialog');
  const input = within(dialog).getByLabelText('Ruta');
  await user.clear(input);
  await user.type(input, to);
  return dialog;
}

beforeEach(() => {
  mocks.rename.mockReset();
  mocks.rename.mockResolvedValue({});
});

describe('Explorer rename with unsaved buffers (FR-01)', () => {
  it('lists the dirty tabs and offers "Guardar y renombrar" instead of "Renombrar"', async () => {
    const { user } = setup({ dirty: ['main.tex'], clean: ['intro.tex'] });
    const dialog = await openRename(user, 'main.tex', 'master.tex');
    expect(within(dialog).getByText('Pestañas con cambios sin guardar afectadas (1):')).toBeInTheDocument();
    expect(within(dialog).getByText('main.tex')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Guardar y renombrar' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Renombrar' })).not.toBeInTheDocument();
  });

  it('saves the affected buffers first, then renames', async () => {
    const order: string[] = [];
    const save = vi.fn(async () => {
      order.push('save');
      return [] as string[];
    });
    mocks.rename.mockImplementation(async () => {
      order.push('rename');
      return {};
    });
    const { user } = setup({ dirty: ['main.tex'], onSaveBuffers: save });
    const dialog = await openRename(user, 'main.tex', 'master.tex');
    await user.click(within(dialog).getByRole('button', { name: 'Guardar y renombrar' }));
    await vi.waitFor(() => expect(mocks.rename).toHaveBeenCalledWith({ from: 'main.tex', to: 'master.tex' }));
    expect(save).toHaveBeenCalledWith(['main.tex']);
    expect(order).toEqual(['save', 'rename']);
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('aborts with a message when a save fails or conflicts: nothing is renamed and the dialog stays open', async () => {
    const { user, notify } = setup({ dirty: ['main.tex'], onSaveBuffers: async (paths) => paths });
    const dialog = await openRename(user, 'main.tex', 'master.tex');
    await user.click(within(dialog).getByRole('button', { name: 'Guardar y renombrar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No se pudo guardar: main.tex. No se ha renombrado nada.');
    expect(mocks.rename).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('No se pudo guardar: main.tex. No se ha renombrado nada.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Cancel leaves everything untouched', async () => {
    const { user, onSaveBuffers } = setup({ dirty: ['main.tex'] });
    const dialog = await openRename(user, 'main.tex', 'master.tex');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(onSaveBuffers).not.toHaveBeenCalled();
    expect(mocks.rename).not.toHaveBeenCalled();
  });

  it('a clean tab renames directly without saving anything', async () => {
    const { user, onSaveBuffers } = setup({ dirty: [], clean: ['main.tex'] });
    const dialog = await openRename(user, 'main.tex', 'master.tex');
    expect(within(dialog).queryByText(/sin guardar afectadas/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Renombrar' }));
    await vi.waitFor(() => expect(mocks.rename).toHaveBeenCalledWith({ from: 'main.tex', to: 'master.tex' }));
    expect(onSaveBuffers).not.toHaveBeenCalled();
  });

  it('a dirty tab elsewhere does not affect the rename', async () => {
    const { user, onSaveBuffers } = setup({ dirty: ['intro.tex'], clean: ['main.tex'] });
    const dialog = await openRename(user, 'main.tex', 'master.tex');
    await user.click(within(dialog).getByRole('button', { name: 'Renombrar' }));
    await vi.waitFor(() => expect(mocks.rename).toHaveBeenCalled());
    expect(onSaveBuffers).not.toHaveBeenCalled();
  });
});
