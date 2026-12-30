import { safeLocalStorage } from '@/lib/storage';

const KEY = 'latexws.research.project';

/** The project whose research was open last: where Research leads (G I, ⌘K, collapsed sidebar). */
export const readLastProject = (): string | null => {
  const stored = safeLocalStorage.getItem(KEY);
  return typeof stored === 'string' ? stored : null;
};
export const writeLastProject = (projectId: string) => void safeLocalStorage.setItem(KEY, projectId);
