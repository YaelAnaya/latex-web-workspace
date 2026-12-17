import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditorWorkspace } from '@/features/editor/lib/editor-workspace';
import type { LspSymbol } from '@/features/editor/lib/lsp-adapter';
import { OutlinePanel } from './OutlinePanel';

const pos = (line: number, character: number) => ({ line, character });

/** TexLab reports the whole section as `selectionRange` for a section without a \label. */
const wholeSection: LspSymbol = {
  name: 'Extra',
  kind: 5,
  range: { start: pos(43, 0), end: pos(45, 19) },
  selectionRange: { start: pos(43, 0), end: pos(45, 19) },
  children: [],
};

function workspaceWith(symbols: LspSymbol[], overrides: { path?: string | null; status?: 'idle' | 'loading' | 'ready' | 'unavailable' } = {}) {
  const snapshot = { path: 'main.tex' as string | null, version: { generation: 1, version: 1 }, symbols, status: 'ready' as 'idle' | 'loading' | 'ready' | 'unavailable', ...overrides };
  const reveal = vi.fn().mockResolvedValue(true);
  const workspace = { outline: { subscribe: () => () => undefined, getSnapshot: () => snapshot }, reveal } as unknown as EditorWorkspace;
  return { workspace, reveal };
}

describe('OutlinePanel', () => {
  it('reveals a symbol with a collapsed cursor at its start, never selecting the whole section', async () => {
    const { workspace, reveal } = workspaceWith([wholeSection]);
    render(<OutlinePanel workspace={workspace} lspAvailable />);
    await userEvent.click(screen.getByText('Extra'));
    expect(reveal).toHaveBeenCalledWith({ path: 'main.tex', range: { start: pos(43, 0), end: pos(43, 0) } });
  });

  describe('states', () => {
    afterEach(() => vi.useRealTimers());

    it('shows the illustrated empty state when TexLab is unavailable', () => {
      const { workspace } = workspaceWith([]);
      render(<OutlinePanel workspace={workspace} lspAvailable={false} />);
      expect(screen.getByText('Sin esquema')).toBeInTheDocument();
      expect(screen.getByText(/TexLab, que no está disponible/)).toBeInTheDocument();
    });

    it('shows the empty state when there is no open document or no symbols', () => {
      const { workspace } = workspaceWith([], { path: null, status: 'idle' });
      const { unmount } = render(<OutlinePanel workspace={workspace} lspAvailable />);
      expect(screen.getByText('Abre un archivo .tex para ver su esquema.')).toBeInTheDocument();
      unmount();
      render(<OutlinePanel workspace={workspaceWith([]).workspace} lspAvailable />);
      expect(screen.getByText('Este documento no tiene secciones ni símbolos.')).toBeInTheDocument();
    });

    it('shows a skeleton, only after 150 ms, while the first outline loads', () => {
      vi.useFakeTimers();
      const { workspace } = workspaceWith([], { status: 'loading' });
      render(<OutlinePanel workspace={workspace} lspAvailable />);
      const status = screen.getByRole('status', { name: 'Cargando esquema…' });
      expect(status).toBeEmptyDOMElement();
      act(() => void vi.advanceTimersByTime(200));
      expect(status).not.toBeEmptyDOMElement();
    });
  });
});
