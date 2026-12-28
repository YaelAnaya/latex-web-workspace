import type { Reference } from '@/lib/api-contract';
import { API_PREFIX } from '@/lib/api';

const DAY_MS = 24 * 3600 * 1000;

export const referenceFileUrl = (referenceId: string) => `${API_PREFIX}/library/references/${encodeURIComponent(referenceId)}/file`;

/** Whole days until the temporary copy may be deleted; 0 when it can go today. */
export const daysLeft = (expiresAt: string, now = Date.now()) => Math.max(0, Math.floor((Date.parse(expiresAt) - now) / DAY_MS + 0.5));

export const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/** Where the article can be read and downloaded: its DOI, else the `url` of its entry. */
export function articleUrl(ref: Pick<Reference, 'doi' | 'fields'>): string | null {
  if (ref.doi) return `https://doi.org/${ref.doi}`;
  const url = ref.fields.find((f) => f.name === 'url')?.value.replace(/^[{"]+|[}"]+$/g, '').trim();
  return url && /^https?:\/\//i.test(url) ? url : null;
}
