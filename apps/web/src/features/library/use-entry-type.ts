import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

const KNOWN = ['article', 'inproceedings', 'conference', 'proceedings', 'book', 'inbook', 'incollection', 'phdthesis', 'mastersthesis', 'thesis', 'techreport', 'report', 'manual', 'online', 'unpublished', 'misc'] as const;
type Known = (typeof KNOWN)[number];

/** BibTeX entry types in the UI language; an unknown one is shown as written. */
export function useEntryType(): (type: string) => string {
  const { t } = useTranslation();
  return useCallback((type) => ((KNOWN as readonly string[]).includes(type) ? t(`views.library.types.${type as Known}`) : type), [t]);
}
