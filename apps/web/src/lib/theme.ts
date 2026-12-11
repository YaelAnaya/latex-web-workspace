import { THEMES, usePreferencesStore, type ThemePreference } from '@/stores/preferences-store';

function resolve(theme: ThemePreference): 'light' | 'dark' {
  if (theme !== THEMES.SYSTEM) return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function apply(theme: ThemePreference) {
  document.documentElement.classList.toggle('dark', resolve(theme) === 'dark');
}

/** Applies the theme class to <html> and keeps it in sync with preference + OS changes. */
export function installThemeSync(): () => void {
  apply(usePreferencesStore.getState().theme);
  const unsubscribe = usePreferencesStore.subscribe((state, prev) => {
    if (state.theme !== prev.theme) apply(state.theme);
  });
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const onChange = () => apply(usePreferencesStore.getState().theme);
  media?.addEventListener('change', onChange);
  return () => {
    unsubscribe();
    media?.removeEventListener('change', onChange);
  };
}
