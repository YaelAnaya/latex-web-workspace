import { describe, expect, it } from 'vitest';
import type { ProjectSettings } from '@/lib/api-contract';
import { settingsPatch, toDraft } from './settings-form';

const saved: ProjectSettings = { rootTex: 'main.tex', engine: 'pdflatex', autoBuild: false, autoSave: false, debounceMs: 800, timeoutSeconds: 120 };

describe('project settings form → PATCH', () => {
  it('sends only the changed fields', () => {
    expect(settingsPatch(saved, toDraft(saved))).toEqual({});
    expect(settingsPatch(saved, { ...toDraft(saved), engine: 'lualatex', autoBuild: true, debounceMs: '1200' })).toEqual({
      engine: 'lualatex',
      autoBuild: true,
      debounceMs: 1200,
    });
  });

  it('rejects numbers outside the server limits or non-integers', () => {
    expect(settingsPatch(saved, { ...toDraft(saved), debounceMs: '200' })).toBeNull();
    expect(settingsPatch(saved, { ...toDraft(saved), timeoutSeconds: '601' })).toBeNull();
    expect(settingsPatch(saved, { ...toDraft(saved), timeoutSeconds: '45.5' })).toBeNull();
    expect(settingsPatch(saved, { ...toDraft(saved), timeoutSeconds: '600', debounceMs: '3000' })).toEqual({ timeoutSeconds: 600, debounceMs: 3000 });
  });

  it('changes the root file', () => {
    expect(settingsPatch(saved, { ...toDraft(saved), rootTex: 'thesis.tex' })).toEqual({ rootTex: 'thesis.tex' });
  });
});
