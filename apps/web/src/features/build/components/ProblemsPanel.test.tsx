import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerRevealHandler } from '@/features/editor/editor-context';
import { mergeProblems } from '../lib/problems';
import { ProblemsPanel } from './ProblemsPanel';

const at = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 0 } });

const state = {
  problems: mergeProblems({
    build: [
      { source: 'build', severity: 'error', message: 'Undefined control sequence', path: 'chapters/intro.tex', range: at(11), stale: false },
      { source: 'build', severity: 'error', message: 'Emergency stop', path: null, range: null, stale: false },
      { source: 'build', severity: 'warning', message: 'Citation undefined', path: 'main.tex', range: at(3), stale: true },
    ],
    lsp: [[{ source: 'lsp', severity: 'warning', message: 'Unused label', path: 'main.tex', range: at(7), stale: false }]],
  }),
  buildStale: true,
  buildError: null,
};

let unregister: (() => void) | null = null;
afterEach(() => {
  unregister?.();
  unregister = null;
});

describe('ProblemsPanel', () => {
  it('lists every problem, including errors without a location, and marks stale ones', () => {
    render(<ProblemsPanel state={state} activePath={null} notify={() => {}} />);
    expect(screen.getByText('Emergency stop')).toBeInTheDocument();
    expect(screen.getByText('Sin ubicación')).toBeInTheDocument();
    expect(screen.getByText('chapters/intro.tex:12')).toBeInTheDocument();
    expect(screen.getAllByText('Obsoleto')).toHaveLength(1);
    expect(screen.getByText(/Algunos diagnósticos de compilación/)).toBeInTheDocument();
  });

  it('clicking a located problem reveals it in the editor', async () => {
    const reveal = vi.fn(async () => true);
    unregister = registerRevealHandler(reveal);
    render(<ProblemsPanel state={state} activePath={null} notify={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Undefined control sequence/ }));
    expect(reveal).toHaveBeenCalledWith({ path: 'chapters/intro.tex', range: at(11) }, {});
    // Location-less problems are not actionable.
    expect(screen.queryByRole('button', { name: /Emergency stop/ })).toBeNull();
  });

  it('filters by source and current file', async () => {
    render(<ProblemsPanel state={state} activePath="main.tex" notify={() => {}} />);
    await userEvent.click(screen.getByRole('radio', { name: 'TexLab' }));
    expect(screen.queryByText('Undefined control sequence')).toBeNull();
    expect(screen.getByText('Unused label')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Todos' }));
    await userEvent.click(screen.getByRole('button', { name: 'Archivo actual' }));
    expect(screen.getByText('Citation undefined')).toBeInTheDocument();
    expect(screen.queryByText('Emergency stop')).toBeNull();
  });

  it('reports when the file cannot be opened', async () => {
    unregister = registerRevealHandler(async () => false);
    const notify = vi.fn();
    render(<ProblemsPanel state={state} activePath={null} notify={notify} />);
    await userEvent.click(screen.getByRole('button', { name: /Undefined control sequence/ }));
    expect(notify).toHaveBeenCalledWith('No se pudo abrir chapters/intro.tex.');
  });
});
