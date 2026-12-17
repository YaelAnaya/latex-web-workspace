import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditorWorkspace } from '../lib/editor-workspace';
import { ReferencesPanel } from './ReferencesPanel';

type State = { status: 'idle' | 'loading' | 'done'; origin: null; query: string; locations: unknown[]; kind: 'references' | 'definitions' };

function workspaceWith(state: Partial<State>) {
  const snapshot: State = { status: 'idle', origin: null, query: '', locations: [], kind: 'references', ...state };
  return { references: { subscribe: () => () => undefined, getSnapshot: () => snapshot }, session: { getState: () => null }, reveal: vi.fn() } as unknown as EditorWorkspace;
}

describe('ReferencesPanel states', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the illustrated empty state with the usage hint before any search', () => {
    render(<ReferencesPanel workspace={workspaceWith({ status: 'idle' })} />);
    expect(screen.getByText('Sin referencias')).toBeInTheDocument();
    expect(screen.getByText(/Mayús\+F12/)).toBeInTheDocument();
  });

  it('keeps a search without results as a quiet one-liner', () => {
    render(<ReferencesPanel workspace={workspaceWith({ status: 'done', query: 'foo' })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Sin resultados para «foo».');
    expect(screen.queryByText(/Mayús\+F12/)).not.toBeInTheDocument();
  });

  it('shows a skeleton, only after 150 ms, while searching', () => {
    vi.useFakeTimers();
    render(<ReferencesPanel workspace={workspaceWith({ status: 'loading' })} />);
    const status = screen.getByRole('status', { name: 'Buscando referencias…' });
    expect(status).toBeEmptyDOMElement();
    act(() => void vi.advanceTimersByTime(200));
    expect(status).not.toBeEmptyDOMElement();
  });
});
