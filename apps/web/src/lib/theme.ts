import { THEMES, usePreferencesStore, type ThemePreference } from '@/stores/preferences-store';

function resolve(theme: ThemePreference): 'light' | 'dark' {
  if (theme !== THEMES.SYSTEM) return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Page background per theme (index.css --background): the browser chrome takes this colour. */
const THEME_COLOR = { light: '#ffffff', dark: '#18181b' } as const;

function apply(theme: ThemePreference) {
  const resolved = resolve(theme);
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  // A manual theme can differ from the OS one: both media-scoped tags take the chosen colour.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = THEME_COLOR[resolved];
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
