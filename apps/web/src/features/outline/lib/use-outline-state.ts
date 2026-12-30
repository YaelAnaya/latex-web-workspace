import { useMemo, useState } from 'react';
import { entryAtLine, floatAtLine, foldText, type DocumentToc, type TocEntry, type TocFloat } from './document-toc';

/**
 * View state of the outline panel: search, the figures/tables switch and folding, plus what
 * the cursor is in. Search shows matches and their ancestors, unfolded; folding resumes when
 * it is cleared. A row the cursor is in but that is folded away is represented by its closest
 * visible ancestor.
 */
export function useOutlineState(toc: DocumentToc, cursorLine: number | null, floatLabel: (f: TocFloat) => string) {
  const [query, setQuery] = useState('');
  const [showFloats, setShowFloats] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() => new Set());
  const q = query.trim();
  const searching = q.length > 0;

  const { keep, floatHits } = useMemo(() => {
    const keep = new Set<number>();
    const floatHits = new Set<TocFloat>();
    if (!q) return { keep, floatHits };
    const needle = foldText(q);
    const hit = (s: string) => foldText(s).includes(needle);
    for (const f of toc.floats) if (hit(`${floatLabel(f)} ${f.caption}`)) floatHits.add(f);
    for (const e of toc.entries) {
      if (!hit(e.title) && !toc.floats.some((f) => f.entry === e.index && floatHits.has(f))) continue;
      for (let p: number | null = e.index; p !== null; p = toc.entries[p]!.parent) keep.add(p);
    }
    return { keep, floatHits };
  }, [toc, q, floatLabel]);

  const ownFloats = (e: TocEntry) => toc.floats.filter((f) => f.entry === e.index);
  /** Figures/tables listed under `e` right now: all of them with the switch on, or the search hits. */
  const floatsOf = (e: TocEntry) => ownFloats(e).filter((f) => (searching ? floatHits.has(f) : showFloats));
  /** Something to fold: subsections, or figures/tables while they are shown. */
  const canFold = (e: TocEntry) => e.children.length > 0 || (showFloats && ownFloats(e).length > 0);
  const isCollapsed = (e: TocEntry) => !searching && canFold(e) && collapsed.has(e.index);
  const inSearch = (e: TocEntry) => !searching || keep.has(e.index);
  const reachable = (e: TocEntry) => {
    for (let p = e.parent; p !== null; p = toc.entries[p]!.parent) if (isCollapsed(toc.entries[p]!)) return false;
    return inSearch(e);
  };

  const current = cursorLine === null ? null : entryAtLine(toc, cursorLine);
  const cursorFloat = cursorLine === null ? null : floatAtLine(toc, cursorLine);
  const floatOwner = cursorFloat && cursorFloat.entry !== null ? toc.entries[cursorFloat.entry]! : null;
  const activeFloat = cursorFloat && floatOwner && floatsOf(floatOwner).includes(cursorFloat) && reachable(floatOwner) && !isCollapsed(floatOwner) ? cursorFloat : null;
  let activeEntry = activeFloat ? null : current;
  while (activeEntry && !reachable(activeEntry)) activeEntry = activeEntry.parent === null ? null : toc.entries[activeEntry.parent]!;
  const trail = new Set<number>();
  for (let e = current; e; e = e.parent === null ? null : toc.entries[e.parent]!) trail.add(e.index);

  const foldable = toc.entries.filter(canFold);
  const allCollapsed = foldable.length > 0 && foldable.every((e) => collapsed.has(e.index));

  const toggle = (index: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  const setAllCollapsed = (fold: boolean) => setCollapsed(fold ? new Set(foldable.map((e) => e.index)) : new Set());

  return {
    query,
    setQuery,
    q,
    searching,
    showFloats,
    setShowFloats,
    floatsOf,
    canFold,
    isCollapsed,
    inSearch,
    activeEntry,
    activeFloat,
    trail,
    toggle,
    setAllCollapsed,
    allCollapsed,
  };
}

export type OutlineViewState = ReturnType<typeof useOutlineState>;
