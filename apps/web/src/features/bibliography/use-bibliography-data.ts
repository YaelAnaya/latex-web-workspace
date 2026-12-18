import { useDeferredValue, useMemo, useSyncExternalStore } from 'react';
import { useEditorSessionInstance } from '@/features/editor/editor-context';
import type { EditorSession } from '@/features/editor/lib/editor-session';
import { useBibliography } from './api';
import { ISSUE_KIND, mergeBibliography, sortRecords, type MergedBibliography } from './lib/merge';
import { parseBibtex, type ParseResult } from './lib/parser';

const BIB_FILE = /\.bib$/i;

/** `[[path, version], …]` of the open `.bib` buffers with unsaved changes (a stable string for the store). */
function dirtyBibKey(session: EditorSession): string {
  const dirty = session
    .dirtyPaths()
    .filter((path) => BIB_FILE.test(path))
    .map((path) => [path, session.getVersion(path)] as const);
  return JSON.stringify(dirty);
}

function subscribeToBuffers(session: EditorSession) {
  return (listener: () => void) => {
    const offTabs = session.subscribe(listener);
    const offDocs = session.addDocumentListener({ changed: listener });
    return () => {
      offTabs();
      offDocs();
    };
  };
}

/** Live parses of the open, dirty `.bib` buffers; re-parsed (deferred) as the user types. */
function useBufferParses(session: EditorSession): ReadonlyMap<string, ParseResult> {
  const key = useSyncExternalStore(
    (listener) => subscribeToBuffers(session)(listener),
    () => dirtyBibKey(session),
    () => '[]',
  );
  const deferredKey = useDeferredValue(key);
  return useMemo(() => {
    const parses = new Map<string, ParseResult>();
    for (const [path] of JSON.parse(deferredKey) as Array<[string, number]>) {
      const text = session.getText(path);
      if (text !== null) parses.set(path, parseBibtex(text));
    }
    return parses;
  }, [deferredKey, session]);
}

export interface BibliographyData extends MergedBibliography {
  loading: boolean;
  /** True while a request is in flight (first load or refetch). */
  fetching: boolean;
  error: unknown;
  /** Lowercased keys of every entry in the merged set (saved files plus dirty buffers, `pliego.bib` included). */
  keys: ReadonlySet<string>;
  /** Lowercased keys defined both in a project `.bib` and in `pliego.bib`, with the project file that defines each. */
  libraryConflicts: ReadonlyMap<string, string>;
  refetch: () => void;
}

/** Server index (saved content) merged with live parses of dirty `.bib` buffers (BACKEND_SCHEMA §2). */
export function useBibliographyData(projectId: string): BibliographyData {
  const session = useEditorSessionInstance();
  const query = useBibliography(projectId);
  const buffers = useBufferParses(session);
  const merged = useMemo(() => {
    const result = mergeBibliography(query.data, buffers);
    return { ...result, records: sortRecords(result.records) };
  }, [query.data, buffers]);
  const keys = useMemo(() => new Set([...merged.records, ...merged.libraryRecords].map((r) => r.key.toLowerCase())), [merged.records, merged.libraryRecords]);
  const libraryConflicts = useMemo(
    () => new Map(merged.issues.filter((i) => i.kind === ISSUE_KIND.LIBRARY_CONFLICT && i.key).map((i) => [i.key!.toLowerCase(), i.path] as const)),
    [merged.issues],
  );
  return { ...merged, keys, libraryConflicts, loading: query.isPending, fetching: query.isFetching, error: query.error, refetch: () => void query.refetch() };
}
