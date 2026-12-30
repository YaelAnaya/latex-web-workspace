import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardField, cardLine, diagnosticGutter, problemAt, stepProblem } from './diagnostic-gutter';
import type { EditorCmDiagnostic } from './lsp-adapter';

const DOC = ['\\documentclass{article}', 'Como muestra \\citep{knuth} y x_i.', '', '\\label{sec:intro}', '\\end{document}'].join('\n');

function lineFrom(view: EditorView, line: number) {
  return view.state.doc.line(line).from;
}

function setup() {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: DOC, extensions: [lineNumbers(), diagnosticGutter()] }) });
  const l2 = lineFrom(view, 2);
  const l4 = lineFrom(view, 4);
  const diagnostics: EditorCmDiagnostic[] = [
    { from: l2 + 13, to: l2 + 19, severity: 'error', message: 'Undefined control sequence.', meta: { origin: 'build', stale: false, tool: 'tex', raw: 'l.2 Como muestra \\citep', located: true } },
    { from: l2 + 29, to: l2 + 32, severity: 'warning', message: 'Missing $ inserted.' },
    { from: l4 + 7, to: l4 + 16, severity: 'info', message: 'Unused label' },
  ];
  view.dispatch(setDiagnostics(view.state, diagnostics));
  const icon = (line: number) => view.dom.querySelector<HTMLElement>(`.cm-diagnostic-icon[data-line="${line}"]`)!;
  return { view, icon, parent };
}

let current: ReturnType<typeof setup> | null = null;
afterEach(() => {
  current?.view.destroy();
  current?.parent.remove();
  current = null;
  vi.useRealTimers();
});

describe('problem gutter', () => {
  beforeEach(() => {
    current = setup();
  });

  it('shows one icon per line with the most severe kind, a count, and one Tab stop', () => {
    const { view, icon } = current!;
    const gutters = [...view.dom.querySelectorAll('.cm-gutter')].map((g) => g.className);
    expect(gutters[0]).toContain('cm-lineNumbers');
    expect(gutters[1]).toContain('cm-diagnostic-gutter');
    expect(icon(2).dataset.severity).toBe('error');
    expect(icon(2).querySelector('.cm-diagnostic-icon-count')?.textContent).toBe('2');
    expect(icon(4).dataset.severity).toBe('info');
    expect(icon(4).querySelector('.cm-diagnostic-icon-count')).toBeNull();
    expect([icon(2).tabIndex, icon(4).tabIndex]).toEqual([0, -1]);
    expect(icon(2).getAttribute('aria-label')).toContain('2');
  });

  it('keeps the focusable icons out of aria-hidden (axe aria-hidden-focus) while other gutters stay hidden', () => {
    const { view } = current!;
    const icon = current!.icon(2);
    for (let el: HTMLElement | null = icon; el && el !== view.dom; el = el.parentElement) expect(el.getAttribute('aria-hidden')).toBeNull();
    const others = [...view.dom.querySelectorAll<HTMLElement>('.cm-gutter:not(.cm-diagnostic-gutter)')];
    expect(others.length).toBeGreaterThan(0);
    for (const g of others) expect(g.getAttribute('aria-hidden')).toBe('true');
  });

  it('click pins the card and a second click closes it', () => {
    const { view, icon } = current!;
    icon(2).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cardLine(view.state)).toBe(2);
    expect(view.state.field(cardField)).toMatchObject({ pinned: true, animate: true });
    expect(icon(2).getAttribute('aria-expanded')).toBe('true');
    icon(2).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cardLine(view.state)).toBeNull();
  });

  it('hover opens after 300 ms, switches at once between icons and closes on leave', () => {
    vi.useFakeTimers();
    const { view, icon } = current!;
    icon(2).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    vi.advanceTimersByTime(299);
    expect(cardLine(view.state)).toBeNull();
    vi.advanceTimersByTime(1);
    expect(view.state.field(cardField)).toMatchObject({ pinned: false, animate: true });
    icon(2).dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: icon(4) }));
    icon(4).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(cardLine(view.state)).toBe(4);
    expect(view.state.field(cardField)!.animate).toBe(false);
    icon(4).dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    vi.advanceTimersByTime(220);
    expect(cardLine(view.state)).toBeNull();
  });

  it('F8 / ⇧F8 walk the problem lines, pinned and without animation, wrapping', () => {
    const { view } = current!;
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true }));
    expect(cardLine(view.state)).toBe(2);
    expect(view.state.field(cardField)).toMatchObject({ pinned: true, animate: false });
    expect(view.state.selection.main.head).toBe(lineFrom(view, 2) + 13);
    stepProblem(view, 1);
    expect(cardLine(view.state)).toBe(4);
    stepProblem(view, 1);
    expect(cardLine(view.state)).toBe(2);
    stepProblem(view, -1);
    expect(cardLine(view.state)).toBe(4);
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(cardLine(view.state)).toBeNull();
  });

  it('↑/↓ move the single Tab stop between icons; Enter pins the card and asks for focus', () => {
    const { view, icon } = current!;
    icon(2).focus();
    icon(2).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(icon(4));
    expect([icon(2).tabIndex, icon(4).tabIndex]).toEqual([-1, 0]);
    icon(4).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(view.state.field(cardField)).toMatchObject({ pinned: true, focus: true, animate: false });
    expect(cardLine(view.state)).toBe(4);
  });

  it('the card closes when its line has no problems left, and follows edits above it', () => {
    const { view } = current!;
    stepProblem(view, 1);
    view.dispatch({ changes: { from: 0, insert: '% comentario\n' } });
    expect(cardLine(view.state)).toBe(3);
    view.dispatch(setDiagnostics(view.state, []));
    expect(cardLine(view.state)).toBeNull();
  });

  it('finds the problem under a position (squiggle hover)', () => {
    const { view } = current!;
    expect(problemAt(view.state, lineFrom(view, 2) + 15)).toEqual({ line: 2, index: 0 });
    expect(problemAt(view.state, lineFrom(view, 2) + 30)).toEqual({ line: 2, index: 1 });
    expect(problemAt(view.state, lineFrom(view, 1))).toBeNull();
  });
});
