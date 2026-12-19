import type { EditorView } from '@codemirror/view';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon, CircleXIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { describeExplanation, problemSourceLabel } from '@/features/build/lib/describe-problem';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { cn } from '@/lib/utils';
import { documentQueryOptions } from '../api';
import { useEditorSessionInstance } from '../editor-context';
import { CARD_EVENTS, cardField, cardHover, cardLine, closeCard, diagnosticCardEvents, lineProblems, setCardIndex, stepProblem, type ProblemSeverity } from '../lib/diagnostic-gutter';
import { planUsePackage, problemHelp, type QuickFix } from '../lib/diagnostic-help';

const STROKE = 1.5;
const MARGIN = 8;
const WIDTH = 480;

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function SeverityIcon({ severity, className }: { severity: ProblemSeverity; className?: string }) {
  if (severity === 'error') return <CircleXIcon aria-hidden strokeWidth={1.75} className={cn('size-3.5 shrink-0 text-error', className)} />;
  if (severity === 'warning') return <TriangleAlertIcon aria-hidden strokeWidth={1.75} className={cn('size-3.5 shrink-0 text-warning', className)} />;
  return <InfoIcon aria-hidden strokeWidth={1.75} className={cn('size-3.5 shrink-0 text-muted-foreground', className)} />;
}

/**
 * Problem card (Ficha) for the gutter icons and squiggles of the code editor: everything at once —
 * severity, place and source, the plain-language reading, the tool's message, quick fixes and the
 * log — with "1 de N" for lines with several problems. Opened/closed by the editor
 * (lib/diagnostic-gutter); placed past the gutter, under its line or above it when the room below is
 * short, never clipped by the editor.
 */
export function DiagnosticCard({ projectId, rootTex }: { projectId: string; rootTex: string | null }) {
  const { t, i18n } = useTranslation();
  const session = useEditorSessionInstance();
  const [, setTick] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);

  // Re-render on card / diagnostics changes, and on tab switches (a card never follows to another file).
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    let active = session.getActivePath();
    const onSession = () => {
      const next = session.getActivePath();
      if (next !== active) {
        active = next;
        const view = session.getView();
        if (view) closeCard(view);
      }
      bump();
    };
    diagnosticCardEvents.addEventListener(CARD_EVENTS.CHANGE, bump);
    const off = session.subscribe(onSession);
    return () => {
      diagnosticCardEvents.removeEventListener(CARD_EVENTS.CHANGE, bump);
      off();
    };
  }, [session]);

  const view = session.getView();
  const state = view?.state ?? null;
  const card = state?.field(cardField, false) ?? null;
  const line = state ? cardLine(state) : null;
  const problems = state && line !== null ? lineProblems(state, line) : [];
  const activePath = session.getActivePath();
  const index = card ? Math.min(card.index, Math.max(problems.length - 1, 0)) : 0;
  const problem = problems[index] ?? null;

  const rootOpen = rootTex !== null && session.has(rootTex);
  const draft = problem && state && activePath ? problemHelp({ message: problem.message, raw: problem.meta?.raw, path: activePath, text: state.doc.toString(), from: problem.from, to: problem.to }) : null;
  // The root's text only matters to offer "load the package"; fetch it when it is not open.
  const rootDoc = useQuery({ ...documentQueryOptions(projectId, rootTex ?? ''), enabled: !!draft?.package && rootTex !== null && !rootOpen });
  const rootText = rootTex === null ? null : rootOpen ? session.getText(rootTex) : (rootDoc.data?.text ?? null);
  const help =
    draft && problem && state && activePath
      ? problemHelp({
          message: problem.message,
          raw: problem.meta?.raw,
          path: activePath,
          text: state.doc.toString(),
          from: problem.from,
          to: problem.to,
          root: rootTex !== null && rootText !== null ? { path: rootTex, text: rootText } : null,
        })
      : null;

  const applyFix = (fix: QuickFix) => {
    if (session.isReadOnly()) return;
    const path = fix.edit.path;
    if (session.getActivePath() !== path) {
      if (session.has(path)) session.activate(path);
      else if (path === rootTex && rootDoc.data) session.open(rootDoc.data);
    }
    const target = session.getActiveView();
    if (!target || session.getActivePath() !== path) return;
    // Re-plan against the live buffer: the card was computed from a possibly older text.
    let edit = fix.edit;
    if (fix.kind === 'loadPackage') {
      const plan = planUsePackage(target.state.doc.toString(), fix.package);
      if (!plan) return;
      edit = { path, from: plan.from, to: plan.from, insert: plan.insert };
    } else if (target.state.sliceDoc(edit.from, edit.to) !== fix.text) return;
    target.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, userEvent: 'input', scrollIntoView: true });
    target.focus();
  };

  // Latest render for listeners registered once.
  const latest = useRef({ view, card, help, applyFix });
  useLayoutEffect(() => {
    latest.current = { view, card, help, applyFix };
  });

  useEffect(() => {
    const onApply = () => {
      const fix = latest.current.help?.fixes[0];
      if (fix) latest.current.applyFix(fix);
    };
    const onPointer = (e: PointerEvent) => {
      const { view: v, card: c } = latest.current;
      if (!v || !c?.pinned) return;
      const target = e.target as Element;
      if (cardRef.current?.contains(target) || target.closest?.('.cm-diagnostic-icon')) return;
      closeCard(v);
    };
    diagnosticCardEvents.addEventListener(CARD_EVENTS.APPLY_FIX, onApply);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      diagnosticCardEvents.removeEventListener(CARD_EVENTS.APPLY_FIX, onApply);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, []);

  if (!view || !card || line === null || !problem || !help || !activePath) return null;

  const explained = help.explanation ? describeExplanation(t, i18n.language, help.explanation, help.package) : null;
  const title = explained?.title ?? problem.message;
  const source = problemSourceLabel(problem.meta?.origin ?? 'lsp', problem.meta?.tool);
  const location = `${nameOf(activePath)}:${line}`;
  // Like the Problems panel: a build position in a buffer with unsaved edits may have moved.
  const dirtyBuild = problem.meta?.origin === 'build' && session.isDirty(activePath);
  const stale = (problem.meta?.stale ?? false) || dirtyBuild;
  const raw = problem.meta?.raw ?? null;

  return (
    <CardFrame
      key={`${activePath}:${line}`}
      cardRef={cardRef}
      view={view}
      line={line}
      animate={card.animate}
      focus={card.focus}
      label={t('workspace.diagnostics.card', { line })}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeCard(view, true);
        } else if (e.key === 'F8') {
          e.preventDefault();
          stepProblem(view, e.shiftKey ? -1 : 1, { focusCard: true });
        } else if (e.key === '.' && (e.metaKey || e.ctrlKey) && help.fixes[0]) {
          e.preventDefault();
          applyFix(help.fixes[0]);
        }
      }}
    >
      <div className="sticky top-0 flex h-8 items-center gap-2 border-b border-border bg-popover pr-1 pl-3 text-[12px] text-muted-foreground">
        <SeverityIcon severity={problem.severity} />
        <span className="font-medium text-foreground">{t(`build.problems.severity.${problem.severity}`)}</span>
        <span className="min-w-0 truncate tabular-nums">
          {location} · {source}
        </span>
        {stale && (
          <span className="shrink-0 border border-warning px-1 text-[11px] leading-4 text-warning" title={problem.meta?.origin === 'lsp' ? t('build.problems.staleLsp') : problem.meta?.stale ? t('build.problems.staleChanged') : t('build.problems.staleDirty')}>
            {t('build.problems.stale')}
          </span>
        )}
        <span className="flex-1" />
        {problems.length > 1 && (
          <span className="flex shrink-0 items-center tabular-nums">
            <button type="button" aria-label={t('workspace.diagnostics.previous')} disabled={index === 0} onClick={() => setCardIndex(view, index - 1)} className={NAV}>
              <ChevronLeftIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
            </button>
            <span aria-live="polite">{t('workspace.diagnostics.pager', { index: index + 1, count: problems.length })}</span>
            <button type="button" aria-label={t('workspace.diagnostics.next')} disabled={index === problems.length - 1} onClick={() => setCardIndex(view, index + 1)} className={NAV}>
              <ChevronRightIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
            </button>
          </span>
        )}
      </div>
      <div className="space-y-2.5 px-3 pt-2.5 pb-3 text-[13px] leading-[1.5]">
        <h3 className="text-[14px] leading-[1.4] font-semibold text-pretty break-words">{title}</h3>
        {explained && <p className="text-pretty">{explained.hint}</p>}
        {explained && <p className="font-mono text-[12px] break-words text-muted-foreground select-text">{problem.message}</p>}
        {help.fixes.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {help.fixes.map((fix, i) => (
                <button
                  key={`${fix.kind}:${fix.edit.from}`}
                  type="button"
                  onClick={() => applyFix(fix)}
                  className={cn(
                    'inline-flex h-7 max-w-full items-center gap-1.5 border px-2.5 text-left text-[12.5px] transition-[background-color,scale] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring active:scale-[0.97]',
                    i === 0
                      ? 'border-primary bg-primary text-primary-foreground hover:bg-[color-mix(in_oklch,var(--primary),var(--foreground)_12%)]'
                      : 'border-border bg-background text-foreground hover:bg-muted',
                  )}
                >
                  <span className="truncate">
                    {fix.kind === 'loadPackage' ? t('workspace.diagnostics.loadPackage', { package: fix.package }) : t('workspace.diagnostics.wrapMath', { text: fix.text })}
                  </span>
                  {fix.kind === 'loadPackage' && fix.edit.path !== activePath && (
                    <span className="shrink-0 text-[11px] opacity-80">{t('workspace.diagnostics.inFile', { file: nameOf(fix.edit.path) })}</span>
                  )}
                </button>
              ))}
            </div>
            <p className="flex items-center gap-1 text-[11.5px] text-muted-foreground">
              <kbd className="border border-border bg-background px-1 font-sans text-[11px] leading-4">{SHORTCUT_LABELS.quickFix()}</kbd>
              {t('workspace.diagnostics.applySuggested')} ·<kbd className="border border-border bg-background px-1 font-sans text-[11px] leading-4">{SHORTCUT_LABELS.nextProblem()}</kbd>
              {t('workspace.diagnostics.nextProblem')}
            </p>
          </div>
        )}
        {raw && <RawLog key={`${line}:${index}`} raw={raw} label={t('workspace.diagnostics.log', { tool: source })} />}
      </div>
    </CardFrame>
  );
}

const NAV =
  'grid size-6 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-40 disabled:hover:bg-transparent';

function RawLog({ raw, label }: { raw: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="-ml-1 flex h-6 items-center gap-1 px-1 text-[12px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronRightIcon aria-hidden strokeWidth={STROKE} className={cn('size-3.5', open && 'rotate-90')} />
        {label}
      </button>
      {open && <pre className="mt-1 max-h-48 overflow-auto border border-border bg-muted px-2.5 py-2 font-mono text-[11.5px] leading-[1.5] whitespace-pre text-foreground select-text">{raw}</pre>}
    </div>
  );
}

/** The positioned, portaled frame: anchored to the line's icon, kept inside the editor, flipped above when needed. */
function CardFrame({
  cardRef,
  view,
  line,
  animate,
  focus,
  label,
  onKeyDown,
  children,
}: {
  cardRef: React.RefObject<HTMLDivElement | null>;
  view: EditorView;
  line: number;
  animate: boolean;
  focus: boolean;
  label: string;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  children: React.ReactNode;
}) {
  const place = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    place.current = () => {
      const el = cardRef.current;
      if (!el) return;
      const icon = view.dom.querySelector<HTMLElement>(`.cm-diagnostic-icon[data-line="${line}"]`);
      const bounds = view.scrollDOM.getBoundingClientRect();
      const ir = icon?.getBoundingClientRect();
      if (!ir || ir.bottom < bounds.top || ir.top > bounds.bottom) {
        el.style.visibility = 'hidden';
        return;
      }
      el.style.visibility = '';
      el.style.maxHeight = '';
      el.style.maxWidth = `${Math.min(WIDTH, bounds.width - MARGIN * 2)}px`;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      // Never over its own line (all of its wrapped rows): below it, or above when the room below is short.
      const block = view.lineBlockAt(view.state.doc.line(Math.min(line, view.state.doc.lines)).from);
      const lineTop = view.documentTop + block.top;
      const lineBottom = view.documentTop + block.bottom;
      const below = bounds.bottom - MARGIN - (lineBottom + 4);
      const above = lineTop - 4 - (bounds.top + MARGIN);
      let top: number;
      let maxH: number | null = null;
      if (h <= below || below >= above) {
        top = lineBottom + 4;
        el.dataset.side = 'below';
        if (h > below) maxH = below;
      } else {
        top = lineTop - 4 - Math.min(h, above);
        el.dataset.side = 'above';
        if (h > above) maxH = above;
      }
      const gutters = view.dom.querySelector('.cm-gutters')?.getBoundingClientRect();
      const left = Math.max(bounds.left + MARGIN, Math.min((gutters?.right ?? ir.right) + 2, bounds.right - MARGIN - w));
      el.style.top = `${Math.round(top)}px`;
      el.style.left = `${Math.round(left)}px`;
      if (maxH !== null) el.style.maxHeight = `${Math.max(120, maxH)}px`;
    };
    place.current();
  });

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place.current();
      });
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    view.scrollDOM.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    // F8 may still be scrolling the line into view: settle once more.
    const settle = window.setTimeout(schedule, 60);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      ro?.disconnect();
      view.scrollDOM.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [cardRef, view]);

  useLayoutEffect(() => {
    if (focus) cardRef.current?.focus();
  }, [focus, cardRef]);

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-animate={animate ? '' : undefined}
      onMouseEnter={() => cardHover(view, true)}
      onMouseLeave={() => cardHover(view, false)}
      onKeyDown={onKeyDown}
      style={{ top: -9999, left: -9999, width: WIDTH }}
      className="diagnostic-card fixed z-50 max-h-[min(440px,calc(100dvh-160px))] overflow-auto overscroll-contain border border-border bg-popover text-popover-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring"
    >
      {children}
    </div>,
    document.body,
  );
}
