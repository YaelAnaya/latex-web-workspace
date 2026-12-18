import type { LibraryFileStatus } from '@/lib/api-contract';

/** Whether the generated file needs the user's attention (a dot on the "Biblioteca" tab). */
export function libraryFileNeedsAttention(status: LibraryFileStatus | undefined): boolean {
  if (!status) return false;
  if (status.state === 'modified' || status.state === 'unavailable') return true;
  if (status.referenceCount === 0) return false;
  return status.state === 'missing' || status.stale || !status.loaded;
}
