import { describe, expect, it } from 'vitest';
import { filterSections, isConfigSection } from './sections';

const sections = [
  { id: 'appearance' as const, title: 'Apariencia', settings: [{ label: 'Idioma de la interfaz', description: 'Se guarda en este navegador.' }, { label: 'Tema de color', description: 'Sigue a macOS.' }] },
  { id: 'git' as const, title: 'Git', settings: [{ label: 'Identidad', description: 'Autor de los commits.' }] },
];

describe('config sections', () => {
  it('a blank query keeps every section', () => {
    expect(filterSections(sections, '  ')).toEqual(sections);
  });

  it('keeps only matching settings, folding accents and case, and drops empty sections', () => {
    const result = filterSections(sections, 'NAVEGADOR');
    expect(result.map((s) => s.id)).toEqual(['appearance']);
    expect(result[0]!.settings.map((s) => s.label)).toEqual(['Idioma de la interfaz']);
    expect(filterSections(sections, 'tema').flatMap((s) => s.settings.map((x) => x.label))).toEqual(['Tema de color']);
    expect(filterSections(sections, 'apariencia')[0]!.settings).toHaveLength(2);
    expect(filterSections(sections, 'identidád').map((s) => s.id)).toEqual(['git']);
    expect(filterSections(sections, 'nada')).toEqual([]);
  });

  it('recognises section ids', () => {
    expect(isConfigSection('agents')).toBe(true);
    expect(isConfigSection('table')).toBe(false);
    expect(isConfigSection(undefined)).toBe(false);
  });
});
