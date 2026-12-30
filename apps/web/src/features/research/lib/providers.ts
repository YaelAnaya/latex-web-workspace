import type { ResearchProvider } from '@/lib/api-contract';

export type ProviderName = ResearchProvider['provider'];

/** Proper nouns: the same in every language. */
export const PROVIDER_NAMES: Record<ProviderName, string> = { ieee: 'IEEE Xplore', scopus: 'Scopus', springer: 'Springer Nature' };
export const PROVIDER_ORDER: readonly ProviderName[] = ['ieee', 'scopus', 'springer'];
