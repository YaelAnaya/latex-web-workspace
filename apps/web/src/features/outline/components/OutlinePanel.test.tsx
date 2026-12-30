import { Text } from '@codemirror/state';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ProjectEditor, OutlineState } from '@/features/editor/lib/project-editor';
import { useSelectionStore } from '@/stores/selection-store';
import { buildToc } from '../lib/document-toc';
import { OutlinePanel } from './OutlinePanel';

const SOURCE = String.raw`\documentclass{article}
\renewcommand{\contentsname}{Índice}
\newcommand{\note}[1]{\textit{#1}}
\begin{document}
\section{Contexto}
\begin{itemize}
  \item Uno
\end{itemize}
\section{Propuesta}
\subsection{Arquitectura}
\begin{figure}
  \caption{Diagrama de componentes}
\end{figure}
\begin{equation}
  x = 1
\end{equation}
\subsection{Almacenamiento}
\end{document}`;

function spaceWith(snapshot: OutlineState) {
  const reveal = vi.fn().mockResolvedValue(true);
  const projectEditor = { outline: { subscribe: () => () => undefined, getSnapshot: () => snapshot }, reveal } as unknown as ProjectEditor;
  return { projectEditor, reveal };
}

function renderPanel(snapshot: OutlineState = { path: 'main.tex', toc: buildToc(Text.of(SOURCE.split('\n'))) }) {
  const { projectEditor, reveal } = spaceWith(snapshot);
  render(
    <TooltipProvider>
      <OutlinePanel projectEditor={projectEditor} />
    </TooltipProvider>,
  );
  return { reveal, tree: screen.getByRole('tree', { name: 'Esquema' }) };
}

const row = (name: RegExp) => screen.getAllByRole('button').find((b) => b.hasAttribute('data-outline-row') && name.test(b.textContent ?? ''))!;
const isHidden = (el: Element) => el.closest('[inert]') !== null;
/** Chevrons are mouse affordances (aria-hidden, out of the tab order): the keyboard folds with ←/→. */
const chevron = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

// Radix measures the tooltip with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

describe('OutlinePanel', () => {
  afterEach(() => act(() => useSelectionStore.setState({ cursor: null })));

  it('lists the sections, numbered, and never commands, environments or items', () => {
    const { tree } = renderPanel();
    expect(within(tree).getByText('Contexto')).toBeInTheDocument();
    expect(row(/^2\.1Arquitectura/)).toBeInTheDocument();
    for (const noise of [/contentsname/, /\\note/, /Itemize/i, /Item/, /Equation/i, /define/]) expect(tree.textContent).not.toMatch(noise);
  });

  it('reveals a section with a collapsed caret at its heading', async () => {
    const { reveal } = renderPanel();
    await userEvent.click(row(/Almacenamiento/));
    expect(reveal).toHaveBeenCalledWith({ path: 'main.tex', range: { start: { line: 16, character: 0 }, end: { line: 16, character: 0 } } });
  });

  it('folds a section: its subsections leave the tab order and the keyboard can unfold it', async () => {
    renderPanel();
    await userEvent.click(chevron('Plegar Propuesta'));
    expect(isHidden(row(/Arquitectura/))).toBe(true);
    row(/Propuesta/).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(isHidden(row(/Arquitectura/))).toBe(false);
  });

  it('lists figures and tables by caption behind the switch and jumps to them', async () => {
    const { reveal } = renderPanel();
    expect(screen.getByText(/Diagrama de componentes/).closest('[inert]')).not.toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Figuras y tablas' }));
    const figure = row(/Figura 1/);
    expect(isHidden(figure)).toBe(false);
    await userEvent.click(figure);
    expect(reveal).toHaveBeenLastCalledWith({ path: 'main.tex', range: { start: { line: 10, character: 0 }, end: { line: 10, character: 0 } } });
  });

  it('marks what the cursor is in: the figure when listed, otherwise its section', async () => {
    renderPanel();
    act(() => useSelectionStore.setState({ cursor: { line: 12, col: 1 } }));
    expect(row(/Arquitectura/)).toHaveAttribute('aria-current', 'location');
    await userEvent.click(screen.getByRole('switch', { name: 'Figuras y tablas' }));
    expect(row(/Figura 1/)).toHaveAttribute('aria-current', 'location');
    expect(row(/Arquitectura/)).not.toHaveAttribute('aria-current');
  });

  it('marks the closest visible section when the cursor is folded away', async () => {
    renderPanel();
    act(() => useSelectionStore.setState({ cursor: { line: 17, col: 1 } }));
    await userEvent.click(chevron('Plegar Propuesta'));
    expect(row(/Propuesta/)).toHaveAttribute('aria-current', 'location');
  });

  it('searches titles and captions, accent-insensitively, and says when nothing matches', async () => {
    renderPanel();
    await userEvent.type(screen.getByRole('textbox', { name: 'Buscar en el índice' }), 'diagrama');
    expect(isHidden(row(/Figura 1/))).toBe(false);
    expect(screen.queryByText('Contexto')).not.toBeInTheDocument();
    await userEvent.clear(screen.getByRole('textbox', { name: 'Buscar en el índice' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Buscar en el índice' }), 'zzz');
    expect(screen.getByText('Nada coincide con “zzz”.')).toBeInTheDocument();
  });

  it('shows what a section holds in its tooltip', async () => {
    renderPanel();
    row(/Arquitectura/).focus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('1 figura · 1 ecuación');
  });

  describe('empty states', () => {
    it('asks to open a .tex file when there is no LaTeX document', () => {
      const { projectEditor } = spaceWith({ path: 'refs.bib', toc: null });
      render(<OutlinePanel projectEditor={projectEditor} />);
      expect(screen.getByText('Abre un archivo .tex para ver su esquema.')).toBeInTheDocument();
    });

    it('says the document has no sections yet', () => {
      const { projectEditor } = spaceWith({ path: 'main.tex', toc: buildToc(Text.of(['\\begin{document}', 'Hola', '\\end{document}'])) });
      render(<OutlinePanel projectEditor={projectEditor} />);
      expect(screen.getByText('Este documento todavía no tiene secciones.')).toBeInTheDocument();
    });
  });
});
