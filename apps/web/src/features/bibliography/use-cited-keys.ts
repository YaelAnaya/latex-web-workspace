import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useEditorSessionInstance } from '@/features/editor/editor-context';
import { LANGUAGE_IDS } from '@/features/editor/lib/languages';
import { sameCounts, scanCitations } from './lib/cited';

const NONE: ReadonlyMap<string, number> = new Map();

/**
 * Keys cited by the active LaTeX document (key → number of citations). Rescanned only when the
 * buffer version changes, and the same Map is returned while the counts are unchanged, so typing
 * that does not touch a citation does not re-render the panel.
 */
export function useCitedKeys(): ReadonlyMap<string, number> {
  const session = useEditorSessionInstance();
  const cache = useRef<{ key: string; counts: ReadonlyMap<string, number> }>({ key: '', counts: NONE });

  const subscribe = useCallback(
    (listener: () => void) => {
      const offTabs = session.subscribe(listener);
      const offDocs = session.addDocumentListener({ changed: listener });
      return () => {
        offTabs();
        offDocs();
      };
    },
    [session],
  );

  const getSnapshot = (): ReadonlyMap<string, number> => {
    const path = session.getActivePath();
    const isLatex = path !== null && session.getSnapshot().tabs.find((tab) => tab.path === path)?.languageId === LANGUAGE_IDS.LATEX;
    const version = isLatex ? session.getDocumentVersion(path) : null;
    if (path === null || !version) {
      cache.current = { key: '', counts: NONE };
      return NONE;
    }
    const key = `${path}\u0000${version.generation}\u0000${version.version}`;
    if (cache.current.key === key) return cache.current.counts;
    const counts = scanCitations(session.getText(path) ?? '');
    cache.current = { key, counts: sameCounts(cache.current.counts, counts) ? cache.current.counts : counts };
    return cache.current.counts;
  };

  return useSyncExternalStore(subscribe, getSnapshot, () => NONE);
}
