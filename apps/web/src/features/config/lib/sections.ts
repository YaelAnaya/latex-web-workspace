import { fold } from '@/features/library/lib/reference';

/** Sections of /config, in index order. The selected one is kept in the `?s=` search param. */
export const CONFIG_SECTIONS = ['appearance', 'editor', 'sidebar', 'git', 'agents', 'research', 'about'] as const;
export type ConfigSectionId = (typeof CONFIG_SECTIONS)[number];

export function isConfigSection(value: unknown): value is ConfigSectionId {
  return typeof value === 'string' && (CONFIG_SECTIONS as readonly string[]).includes(value);
}

export interface SettingText {
  label: string;
  description: string;
}

export interface SectionText<S extends SettingText> {
  id: ConfigSectionId;
  title: string;
  settings: S[];
}

/**
 * Sections keeping only the settings whose section title, label or description contain the
 * query (accents and case folded); sections left empty are dropped. A blank query keeps all.
 */
export function filterSections<S extends SettingText, T extends SectionText<S>>(sections: readonly T[], query: string): T[] {
  const q = fold(query.trim());
  if (!q) return [...sections];
  return sections
    .map((section) => ({ ...section, settings: section.settings.filter((s) => fold(`${section.title} ${s.label} ${s.description}`).includes(q)) }))
    .filter((section) => section.settings.length > 0);
}
