import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { clamp } from '@/lib/clamp';
import { DEFAULT_LANGUAGE, isLanguage, type Language } from '@/lib/i18n';
import { safeJSONStorage } from '@/lib/storage';

export const THEMES = { SYSTEM: 'system', LIGHT: 'light', DARK: 'dark' } as const;
export type ThemePreference = (typeof THEMES)[keyof typeof THEMES];

export const EDITOR_FONT_SIZE = { MIN: 10, MAX: 24, DEFAULT: 14 } as const;

interface PreferencesState {
  theme: ThemePreference;
  language: Language;
  editorFontSize: number;
  setTheme: (theme: ThemePreference) => void;
  setLanguage: (language: Language) => void;
  setEditorFontSize: (size: number) => void;
}

/**
 * UI preferences (theme, language, editor font size): a per-browser setting kept in
 * localStorage; the API has no per-user preferences endpoint.
 */
export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set) => ({
      theme: THEMES.SYSTEM,
      language: DEFAULT_LANGUAGE,
      editorFontSize: EDITOR_FONT_SIZE.DEFAULT,
      setTheme: (theme) => set({ theme }),
      setLanguage: (language) => set({ language }),
      setEditorFontSize: (size) =>
        set({ editorFontSize: clamp(Math.round(size), EDITOR_FONT_SIZE.MIN, EDITOR_FONT_SIZE.MAX) }),
    }),
    {
      name: 'latexws.preferences.v1',
      storage: safeJSONStorage,
      version: 1,
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<PreferencesState>;
        return {
          ...current,
          theme: Object.values(THEMES).includes(p.theme as ThemePreference) ? (p.theme as ThemePreference) : current.theme,
          language: isLanguage(p.language) ? p.language : current.language,
          editorFontSize:
            typeof p.editorFontSize === 'number'
              ? clamp(p.editorFontSize, EDITOR_FONT_SIZE.MIN, EDITOR_FONT_SIZE.MAX)
              : current.editorFontSize,
        };
      },
    },
  ),
);
