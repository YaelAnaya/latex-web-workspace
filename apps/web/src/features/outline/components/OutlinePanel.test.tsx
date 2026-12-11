import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

function workspaceWith(symbols: LspSymbol[]) {
  const snapshot = { path: 'main.tex', version: { generation: 1, version: 1 }, symbols, status: 'ready' as const };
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
});
