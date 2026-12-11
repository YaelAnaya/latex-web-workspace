import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { en } from './en';
import { es } from './es';

export const LANGUAGES = { ES: 'es', EN: 'en' } as const;
export type Language = (typeof LANGUAGES)[keyof typeof LANGUAGES];
export const DEFAULT_LANGUAGE: Language = LANGUAGES.ES;

export const resources = {
  es: { translation: es },
  en: { translation: en },
} as const;

export function isLanguage(value: unknown): value is Language {
  return value === LANGUAGES.ES || value === LANGUAGES.EN;
}

/** Initialise once; safe to call from tests. */
export function initI18n(language: Language = DEFAULT_LANGUAGE) {
  if (!i18next.isInitialized) {
    void i18next.use(initReactI18next).init({
      resources,
      lng: language,
      fallbackLng: DEFAULT_LANGUAGE,
      interpolation: { escapeValue: false }, // React escapes
      returnNull: false,
      initImmediate: false,
      showSupportNotice: false,
    });
  } else if (i18next.language !== language) {
    void i18next.changeLanguage(language);
  }
  if (typeof document !== 'undefined') document.documentElement.lang = language;
  return i18next;
}

export { i18next };
