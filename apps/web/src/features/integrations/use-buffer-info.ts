import { use, useSyncExternalStore } from 'react';
import { EditorSessionContext } from '@/features/editor/editor-context';
import type { BufferInfo } from './lib/proposals';

const noopSubscribe = () => () => {};
const SEP = '\u0000';

/**
 * Editor state of `path` for the proposal review: null when the file is not open
 * in a tab (or there is no editor session), otherwise whether the buffer has
 * unsaved changes and which disk hash it is based on. Reads the session's own
 * store, so it follows typing/saves/reloads live.
 */
export function useBufferInfo(path: string): BufferInfo | null {
  const session = use(EditorSessionContext);
  const key = useSyncExternalStore(
    session ? session.subscribe : noopSubscribe,
    () => (session?.has(path) ? `${session.isDirty(path) ? '1' : '0'}${SEP}${session.getBaseHash(path) ?? ''}` : ''),
    () => '',
  );
  if (key === '') return null;
  const [dirty, baseHash] = key.split(SEP);
  return { dirty: dirty === '1', baseHash: baseHash ? baseHash : null };
}
