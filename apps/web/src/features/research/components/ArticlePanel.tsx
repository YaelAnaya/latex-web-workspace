import { ChevronDownIcon, ChevronsDownUpIcon, ChevronsRightIcon, ChevronsUpDownIcon, ChevronUpIcon, ExternalLinkIcon, FileTextIcon } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { PANEL_MOTION } from '@/components/app/Resizer';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { cn } from '@/lib/utils';
import type { ArticleRow } from '../lib/articles';
import { SECTIONS } from '../lib/notes';
import type { Decisions } from '../use-decisions';
import { useFolds } from '../use-folds';
import { ArticleText } from './ArticleText';
import { DecisionLine } from './Panes';

const PARTS = [...SECTIONS, 'evidence', 'others'];

interface ArticlePanelProps {
  /** Without it the panel is closed. */
  article: ArticleRow | undefined;
  /** The list it was opened from, in its order: previous and next walk it. */
  ids: readonly string[];
  loading: boolean;
  decisions: Decisions;
  onOpen: (id: string) => void;
  onClose: () => void;
}

/**
 * An article over the table (ADR-0018). The table stays in use: another row changes the article here, and
 * only opening and closing move. It is always mounted, so that it can turn back halfway.
 */
export function ArticlePanel({ article, ids, loading, decisions, onOpen, onClose }: ArticlePanelProps) {
  const { t } = useTranslation();
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const folds = useFolds();
  const open = !!article;
  // What was open is still there while it leaves.
  const [last, setLast] = useState(article);
  if (article && article !== last) setLast(article);
  const a = article ?? last;
  // In "to review", deciding the last finding takes the article out of the list: next goes on from its place.
  const now = a ? ids.indexOf(a.id) : -1;
  const [place, setPlace] = useState(now);
  if (now >= 0 && now !== place) setPlace(now);
  const previous = ids[(now >= 0 ? now : place) - 1];
  const next = ids[now >= 0 ? now + 1 : place];

  // The focus stays in the row, for its arrows. From a link there is no row: Escape has to work too.
  useEffect(() => {
    if (open && (!document.activeElement || document.activeElement === document.body)) panel.current?.focus({ preventScroll: true });
  }, [open]);

  const step = (id: string) => {
    onOpen(id);
    // The button can be disabled at the end of the list and would lose the focus.
    const to = ids.indexOf(id);
    if (to === 0 || to === ids.length - 1) panel.current?.focus({ preventScroll: true });
  };
  // Only the parts this article has.
  const absent = (id: string) => (id === 'others' ? (a?.findings.filter((f) => f.kind === 'review').length ?? 0) < 2 : id !== 'evidence' && !a?.review?.sections[id]?.trim());
  const folded = PARTS.every((id) => absent(id) || folds.closed.has(id));

  return (
    <aside
      ref={panel}
      aria-labelledby={titleId}
      aria-hidden={!open || undefined}
      inert={!open}
      tabIndex={-1}
      onKeyDown={(e) => {
        // An open tooltip keeps Escape for itself: one press has to be enough.
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && !open) setLast(undefined);
      }}
      className={cn(
        'fixed inset-y-0 right-0 z-40 flex w-[min(46rem,calc(100vw-3rem))] flex-col border-l border-border bg-background outline-none',
        'transition-[translate,visibility]',
        PANEL_MOTION,
        open ? 'shadow-[-12px_0_32px_-16px_rgb(0_0_0/0.16)]' : 'invisible translate-x-full',
      )}
    >
      {a && (
        <>
          <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
            <IconButton label={t('research.pane.close')} shortcut="Esc" onClick={onClose}>
              <ChevronsRightIcon strokeWidth={1.5} />
            </IconButton>
            <span className="ml-1 min-w-0 flex-1 truncate font-mono text-[12px] text-muted-foreground" title={a.citekey}>
              {a.citekey}
            </span>
            <IconButton label={t(folded ? 'research.article.unfoldAll' : 'research.article.foldAll')} onClick={() => folds.set(folded ? [] : PARTS)}>
              {folded ? <ChevronsUpDownIcon strokeWidth={1.5} /> : <ChevronsDownUpIcon strokeWidth={1.5} />}
            </IconButton>
            {/* Both in another tab: what is being read stays here. */}
            {a.ref?.doi && (
              <IconButton label={t('research.article.openDoi')} asChild>
                <a href={`https://doi.org/${a.ref.doi}`} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon strokeWidth={1.5} />
                </a>
              </IconButton>
            )}
            {a.ref?.file && (
              <IconButton label={t('research.pane.readPdf')} asChild>
                <Link to="/library/$referenceId/read" params={{ referenceId: a.id }} target="_blank">
                  <FileTextIcon strokeWidth={1.5} />
                </Link>
              </IconButton>
            )}
            {ids.length > 0 && (
              <>
                {now >= 0 && <span className="pr-1 pl-2 text-[12px] text-muted-foreground tabular-nums">{t('research.pane.position', { at: now + 1, total: ids.length })}</span>}
                <IconButton label={t('research.pane.previous')} disabled={!previous} onClick={() => previous && step(previous)}>
                  <ChevronUpIcon strokeWidth={1.5} />
                </IconButton>
                <IconButton label={t('research.pane.next')} disabled={!next} onClick={() => next && step(next)}>
                  <ChevronDownIcon strokeWidth={1.5} />
                </IconButton>
              </>
            )}
          </header>
          {/* The library brings the title: without it the text would change under the reader. */}
          {loading ? <PanelSkeleton label={t('common.loading')} /> : <ArticleText key={a.id} article={a} titleId={titleId} decisions={decisions} folds={folds} />}
          <DecisionLine decisions={decisions} />
        </>
      )}
    </aside>
  );
}
