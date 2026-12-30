import { forEachDiagnostic, setDiagnosticsEffect } from '@codemirror/lint';
import { Prec, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type RangeSet } from '@codemirror/state';
import { EditorView, gutter, GutterMarker, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { i18next } from '@/lib/i18n';
import type { DiagnosticMeta, EditorCmDiagnostic } from './lsp-adapter';
import './diagnostic-card.css';

/**
 * Problems in the gutter (Ficha): one severity icon per line right after the line numbers (the most
 * severe problem, a tiny count when there are several) and the state of the problem card that opens
 * from it. The card itself is React (DiagnosticCard); this module owns everything that lives in the
 * editor: markers, hover timing, click/keyboard on icons, roving focus, F8 / ⇧F8 and ⌘.
 *
 *   hover icon or squiggle 300 ms → card (instant while another card is open)
 *   click / Enter → pinned (Enter also moves focus into it) · Esc or click outside → closed
 */

export type ProblemSeverity = EditorCmDiagnostic['severity'];

export interface LineProblem {
  from: number;
  to: number;
  severity: ProblemSeverity;
  message: string;
  meta: DiagnosticMeta | null;
}

const RANK: Record<ProblemSeverity, number> = { error: 0, warning: 1, info: 2, hint: 3 };

const OPEN_DELAY = 300;
const CLOSE_DELAY = 220;

/** Every diagnostic of the state, grouped by 1-based line, most severe first within a line. */
export function problemsByLine(state: EditorState): Map<number, LineProblem[]> {
  const lines = new Map<number, LineProblem[]>();
  forEachDiagnostic(state, (d: EditorCmDiagnostic, from, to) => {
    const line = state.doc.lineAt(Math.min(from, state.doc.length)).number;
    const list = lines.get(line) ?? [];
    list.push({ from, to, severity: d.severity, message: d.message, meta: d.meta ?? null });
    lines.set(line, list);
  });
  for (const list of lines.values()) list.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.from - b.from);
  return lines;
}

export function lineProblems(state: EditorState, line: number): LineProblem[] {
  return problemsByLine(state).get(line) ?? [];
}

/** The problem whose range covers `pos` (pointer over a squiggle), with its line and index in the card. */
export function problemAt(state: EditorState, pos: number): { line: number; index: number } | null {
  for (const [line, list] of problemsByLine(state)) {
    const index = list.findIndex((p) => pos >= p.from && pos < Math.max(p.to, p.from + 1));
    if (index >= 0) return { line, index };
  }
  return null;
}

/* ---------- card state ---------- */

export interface CardState {
  /** Start of the card's line (mapped through edits). */
  pos: number;
  index: number;
  pinned: boolean;
  /** Pointer-opened from nothing: the only case that animates. */
  animate: boolean;
  /** Move focus into the card (Enter on an icon). */
  focus: boolean;
}

export const setCard = StateEffect.define<CardState | null>({ map: (value, changes) => value && { ...value, pos: changes.mapPos(value.pos) } });

export const cardField = StateField.define<CardState | null>({
  create: () => null,
  update(value, tr) {
    let next = value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
    for (const e of tr.effects) if (e.is(setCard)) next = e.value;
    // A fixed line has nothing left to show: the card goes with its icon.
    if (next && (tr.docChanged || tr.effects.some((e) => e.is(setDiagnosticsEffect)))) {
      if (lineProblems(tr.state, tr.state.doc.lineAt(next.pos).number).length === 0) return null;
    }
    return next;
  },
});

export function cardLine(state: EditorState): number | null {
  const card = state.field(cardField, false);
  return card ? state.doc.lineAt(Math.min(card.pos, state.doc.length)).number : null;
}

/** The line whose icon is the gutter's single Tab stop (roving tabindex). */
const setRoving = StateEffect.define<number>({ map: (pos, changes) => changes.mapPos(pos) });
const rovingField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    let next = value !== null && tr.docChanged ? tr.changes.mapPos(value) : value;
    for (const e of tr.effects) if (e.is(setRoving)) next = e.value;
    return next;
  },
});

/* ---------- markers ---------- */

const SVG: Record<'error' | 'warning' | 'info', string> = {
  error: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  warning: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
};
const iconKind = (s: ProblemSeverity) => (s === 'hint' ? 'info' : s);

function iconLabel(line: number, problems: readonly LineProblem[]): string {
  const t = i18next.t.bind(i18next);
  const lead = problems[0]!;
  return t('editor.diagnostics.iconLabel', {
    line,
    count: problems.length,
    severity: t(`build.problems.severity.${lead.severity}`),
    message: lead.message,
  });
}

/** Tab stop: the roving line, else the first line with problems. */
function tabStopLine(state: EditorState): number | null {
  const roving = state.field(rovingField, false);
  const lines = state.field(markersField, false)?.lines ?? [];
  if (roving !== null && roving !== undefined) {
    const line = state.doc.lineAt(Math.min(roving, state.doc.length)).number;
    if (lines.includes(line)) return line;
  }
  return lines[0] ?? null;
}

class IconMarker extends GutterMarker {
  readonly line: number;
  readonly severity: ProblemSeverity;
  readonly count: number;
  readonly label: string;
  constructor(line: number, severity: ProblemSeverity, count: number, label: string) {
    super();
    this.line = line;
    this.severity = severity;
    this.count = count;
    this.label = label;
  }
  // Open state and Tab stop are synced on the live element (see syncIcons) so focus survives.
  override eq(other: IconMarker) {
    return other.line === this.line && other.severity === this.severity && other.count === this.count && other.label === this.label;
  }
  override toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const el = doc.createElement('span');
    el.className = 'cm-diagnostic-icon';
    el.dataset.line = String(this.line);
    el.dataset.severity = iconKind(this.severity);
    el.setAttribute('role', 'button');
    el.setAttribute('aria-haspopup', 'dialog');
    el.setAttribute('aria-label', this.label);
    el.tabIndex = tabStopLine(view.state) === this.line ? 0 : -1;
    el.setAttribute('aria-expanded', String(cardLine(view.state) === this.line));
    el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG[iconKind(this.severity)]}</svg>`;
    if (this.count > 1) {
      const count = doc.createElement('span');
      count.className = 'cm-diagnostic-icon-count';
      count.setAttribute('aria-hidden', 'true');
      count.textContent = String(this.count);
      el.append(count);
    }
    return el;
  }
}

const spacer = new (class extends GutterMarker {
  override toDOM(view: EditorView) {
    const el = view.dom.ownerDocument.createElement('span');
    el.className = 'cm-diagnostic-icon cm-diagnostic-icon-spacer';
    return el;
  }
})();

interface Markers {
  set: RangeSet<GutterMarker>;
  lines: number[];
}

function buildMarkers(state: EditorState): Markers {
  const builder = new RangeSetBuilder<GutterMarker>();
  const lines = [...problemsByLine(state)].sort((a, b) => a[0] - b[0]);
  for (const [line, list] of lines) {
    const from = state.doc.line(line).from;
    builder.add(from, from, new IconMarker(line, list[0]!.severity, list.length, iconLabel(line, list)));
  }
  return { set: builder.finish(), lines: lines.map(([line]) => line) };
}

const markersField = StateField.define<Markers>({
  create: buildMarkers,
  update(value, tr) {
    return tr.docChanged || tr.effects.some((e) => e.is(setDiagnosticsEffect)) ? buildMarkers(tr.state) : value;
  },
});

const iconSelector = (line: number) => `.cm-diagnostic-icon[data-line="${line}"]`;

export function iconElement(view: EditorView, line: number): HTMLElement | null {
  return view.dom.querySelector<HTMLElement>(iconSelector(line));
}

function syncIcons(view: EditorView) {
  const open = cardLine(view.state);
  const stop = tabStopLine(view.state);
  for (const el of view.dom.querySelectorAll<HTMLElement>('.cm-diagnostic-icon[data-line]')) {
    const line = Number(el.dataset.line);
    el.tabIndex = line === stop ? 0 : -1;
    el.setAttribute('aria-expanded', String(line === open));
  }
}

/* ---------- commands ---------- */

/** Card notifications for the React layer (one editor view per open project). */
export const diagnosticCardEvents = new EventTarget();
export const CARD_EVENTS = { CHANGE: 'change', APPLY_FIX: 'apply-fix' } as const;
const emit = (type: string) => diagnosticCardEvents.dispatchEvent(new Event(type));

export function openCard(view: EditorView, line: number, options: Partial<Omit<CardState, 'pos'>> = {}) {
  view.dispatch({
    effects: [
      setCard.of({ pos: view.state.doc.line(line).from, index: 0, pinned: false, animate: false, focus: false, ...options }),
      setRoving.of(view.state.doc.line(line).from),
    ],
  });
}

/** Closes the card; `refocus` puts focus back on its icon (Esc from inside the card). */
export function closeCard(view: EditorView, refocus = false) {
  const line = cardLine(view.state);
  if (line === null) return;
  view.dispatch({ effects: setCard.of(null) });
  if (refocus) (iconElement(view, line) ?? view.contentDOM).focus();
}

export function setCardIndex(view: EditorView, index: number) {
  const card = view.state.field(cardField, false);
  if (card) view.dispatch({ effects: setCard.of({ ...card, index, animate: false, focus: false }) });
}

/** F8 / ⇧F8: next / previous line with problems in this file (wrapping), card pinned, no animation. */
export function stepProblem(view: EditorView, dir: 1 | -1, options: { focusCard?: boolean } = {}): boolean {
  const lines = view.state.field(markersField, false)?.lines ?? [];
  if (lines.length === 0) return false;
  // With a card open, move past its line; from the cursor, its own line counts (F8 opens it).
  const open = cardLine(view.state);
  const from = open ?? view.state.doc.lineAt(view.state.selection.main.head).number;
  const target =
    dir === 1
      ? (lines.find((l) => (open === null ? l >= from : l > from)) ?? lines[0]!)
      : ([...lines].reverse().find((l) => (open === null ? l <= from : l < from)) ?? lines.at(-1)!);
  const first = lineProblems(view.state, target)[0]!;
  view.dispatch({
    selection: { anchor: first.from },
    effects: [
      EditorView.scrollIntoView(first.from, { y: 'center' }),
      setCard.of({ pos: view.state.doc.line(target).from, index: 0, pinned: true, animate: false, focus: options.focusCard ?? false }),
      setRoving.of(view.state.doc.line(target).from),
    ],
  });
  return true;
}

/* ---------- pointer + keyboard ---------- */

class CardPointer {
  private readonly view: EditorView;
  private hoverTimer: ReturnType<typeof setTimeout> | undefined;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private hoveredIcon: HTMLElement | null = null;
  private hoveredRange: string | null = null;

  constructor(view: EditorView) {
    this.view = view;
    const dom = view.dom;
    dom.addEventListener('mouseover', this.onOver);
    dom.addEventListener('mouseout', this.onOut);
    dom.addEventListener('mousemove', this.onMove);
    view.contentDOM.addEventListener('mouseleave', this.onLeaveText);
    dom.addEventListener('mousedown', this.onDown);
    dom.addEventListener('click', this.onClick);
    dom.addEventListener('keydown', this.onKey);
    dom.addEventListener('focusin', this.onFocus);
  }

  destroy() {
    this.clear();
    const dom = this.view.dom;
    dom.removeEventListener('mouseover', this.onOver);
    dom.removeEventListener('mouseout', this.onOut);
    dom.removeEventListener('mousemove', this.onMove);
    this.view.contentDOM.removeEventListener('mouseleave', this.onLeaveText);
    dom.removeEventListener('mousedown', this.onDown);
    dom.removeEventListener('click', this.onClick);
    dom.removeEventListener('keydown', this.onKey);
    dom.removeEventListener('focusin', this.onFocus);
  }

  private clear() {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
  }

  private card() {
    return this.view.state.field(cardField, false) ?? null;
  }

  private scheduleOpen(line: number, index = 0) {
    this.clear();
    const card = this.card();
    if (card?.pinned) return;
    if (card) {
      if (cardLine(this.view.state) !== line || card.index !== index) openCard(this.view, line, { index });
      return;
    }
    this.hoverTimer = setTimeout(() => {
      if (line <= this.view.state.doc.lines && lineProblems(this.view.state, line).length > 0) openCard(this.view, line, { index, animate: true });
    }, OPEN_DELAY);
  }

  scheduleClose = () => {
    clearTimeout(this.hoverTimer);
    const card = this.card();
    if (!card || card.pinned) return;
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => {
      if (this.card() && !this.card()!.pinned) this.view.dispatch({ effects: setCard.of(null) });
    }, CLOSE_DELAY);
  };

  /** The pointer entered the card (React): keep it open. */
  holdOpen = () => clearTimeout(this.closeTimer);

  private icon(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>('.cm-diagnostic-icon[data-line]') : null;
  }

  private onOver = (e: MouseEvent) => {
    const icon = this.icon(e.target);
    if (!icon || icon === this.hoveredIcon) return;
    this.hoveredIcon = icon;
    this.scheduleOpen(Number(icon.dataset.line));
  };

  private onOut = (e: MouseEvent) => {
    if (!this.hoveredIcon || this.hoveredIcon.contains(e.relatedTarget as Node | null)) return;
    this.hoveredIcon = null;
    this.scheduleClose();
  };

  private onMove = (e: MouseEvent) => {
    if (!this.view.contentDOM.contains(e.target as Node)) return;
    const pos = this.view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    const hit = problemAt(this.view.state, pos);
    const key = hit ? `${hit.line}:${hit.index}` : null;
    if (key === this.hoveredRange) return;
    this.hoveredRange = key;
    if (hit) this.scheduleOpen(hit.line, hit.index);
    else this.scheduleClose();
  };

  private onLeaveText = () => {
    if (this.hoveredRange === null) return;
    this.hoveredRange = null;
    this.scheduleClose();
  };

  private onDown = (e: MouseEvent) => {
    if (this.icon(e.target)) e.preventDefault(); // no caret move, no focus jump
  };

  private onClick = (e: MouseEvent) => {
    const icon = this.icon(e.target);
    if (!icon) return;
    this.clear();
    const line = Number(icon.dataset.line);
    const card = this.card();
    if (card?.pinned && cardLine(this.view.state) === line) closeCard(this.view);
    else openCard(this.view, line, { pinned: true, animate: !card });
  };

  private onFocus = (e: FocusEvent) => {
    const icon = this.icon(e.target);
    if (!icon) return;
    const pos = this.view.state.doc.line(Number(icon.dataset.line)).from;
    if (this.view.state.field(rovingField, false) !== pos) this.view.dispatch({ effects: setRoving.of(pos) });
  };

  private onKey = (e: KeyboardEvent) => {
    const icon = this.icon(e.target);
    if (!icon) return;
    // The editor keymap only listens on the text: repeat its card keys for a focused icon.
    if (e.key === 'F8' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      stepProblem(this.view, e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'Escape' && this.card()) {
      e.preventDefault();
      closeCard(this.view);
      return;
    }
    if (e.key === '.' && (e.metaKey || e.ctrlKey) && this.card()) {
      e.preventDefault();
      emit(CARD_EVENTS.APPLY_FIX);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const line = Number(icon.dataset.line);
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.clear();
      openCard(this.view, line, { pinned: true, focus: true });
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const lines = this.view.state.field(markersField).lines;
      const at = lines.indexOf(line);
      const next = { ArrowDown: lines[at + 1], ArrowUp: lines[at - 1], Home: lines[0], End: lines.at(-1) }[e.key];
      if (next !== undefined) this.focusIcon(next);
    }
  };

  /** Moves the gutter's Tab stop to `line` and focuses its icon (scrolling it into view first). */
  private focusIcon(line: number) {
    const pos = this.view.state.doc.line(line).from;
    this.view.dispatch({ effects: [setRoving.of(pos), EditorView.scrollIntoView(pos, { y: 'nearest' })] });
    const focus = () => iconElement(this.view, line)?.focus({ preventScroll: true });
    if (iconElement(this.view, line)) focus();
    else this.view.requestMeasure({ read: () => null, write: focus });
  }
}

const cardPointer = ViewPlugin.fromClass(CardPointer);

/** React → editor: the pointer entered or left the card. */
export function cardHover(view: EditorView, inside: boolean) {
  const plugin = view.plugin(cardPointer);
  if (!plugin) return;
  if (inside) plugin.holdOpen();
  else plugin.scheduleClose();
}

/* ---------- extension ---------- */

const cardKeymap = Prec.high(
  keymap.of([
    { key: 'F8', run: (view) => stepProblem(view, 1), preventDefault: true },
    { key: 'Shift-F8', run: (view) => stepProblem(view, -1), preventDefault: true },
    {
      key: 'Escape',
      run: (view) => {
        if (cardLine(view.state) === null) return false;
        closeCard(view);
        return true;
      },
    },
    {
      key: 'Mod-.',
      run: (view) => {
        if (cardLine(view.state) === null) return false;
        emit(CARD_EVENTS.APPLY_FIX);
        return true;
      },
      preventDefault: true,
    },
  ]),
);

function onUpdate(update: ViewUpdate) {
  const changed =
    update.startState.field(cardField, false) !== update.state.field(cardField, false) ||
    update.startState.field(rovingField, false) !== update.state.field(rovingField, false) ||
    update.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect))) ||
    update.docChanged ||
    update.viewportChanged;
  if (!changed) return;
  syncIcons(update.view);
  emit(CARD_EVENTS.CHANGE);
}

/**
 * CodeMirror hides the whole gutter column from assistive tech (`aria-hidden` on `.cm-gutters`), which
 * would hide the focusable problem icons too (axe: aria-hidden-focus). Move the attribute down: every
 * gutter except ours stays hidden (line numbers, folding), ours stays exposed.
 */
function exposeProblemGutter(view: EditorView) {
  for (const gutters of view.scrollDOM.querySelectorAll<HTMLElement>(':scope > .cm-gutters')) {
    gutters.removeAttribute('aria-hidden');
    for (const g of gutters.querySelectorAll<HTMLElement>(':scope > .cm-gutter')) {
      if (g.classList.contains('cm-diagnostic-gutter')) g.removeAttribute('aria-hidden');
      else g.setAttribute('aria-hidden', 'true');
    }
  }
}

const problemGutterA11y = ViewPlugin.define((view) => {
  exposeProblemGutter(view);
  return { update: (u: ViewUpdate) => exposeProblemGutter(u.view) };
});

/** The problem gutter + card state. Replaces `lintGutter()`; squiggles stay with `@codemirror/lint`. */
export function diagnosticGutter(): Extension {
  return [
    cardField,
    rovingField,
    markersField,
    gutter({
      class: 'cm-diagnostic-gutter',
      markers: (view) => view.state.field(markersField).set,
      initialSpacer: () => spacer,
    }),
    problemGutterA11y,
    cardPointer,
    cardKeymap,
    EditorView.updateListener.of(onUpdate),
    // One card only: CodeMirror's own lint tooltip stays hidden (the squiggle opens the card instead).
    EditorView.theme({ '.cm-tooltip:has(> .cm-tooltip-lint)': { display: 'none' } }),
  ];
}
