import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api, onUnauthorized } from '@/lib/api';
import { initI18n, i18next } from '@/lib/i18n';
import { queryKeys } from '@/lib/query-keys';
import { installThemeSync } from '@/lib/theme';
import { usePreferencesStore } from '@/stores/preferences-store';
import './index.css';

initI18n(usePreferencesStore.getState().language);
usePreferencesStore.subscribe((state, prev) => {
  if (state.language !== prev.language) {
    void i18next.changeLanguage(state.language);
    document.documentElement.lang = state.language;
  }
});
installThemeSync();

const queryClient = createAppQueryClient();
const router = createAppRouter({ queryClient, api });

// Any 401 (expired/revoked session) → /login, keeping where the user was.
// Editor buffers are not touched; drafts recovery handles unsaved text.
onUnauthorized(() => {
  const { pathname, href } = router.state.location;
  api.csrf.set(null);
  queryClient.removeQueries({ queryKey: queryKeys.session() });
  if (pathname !== '/login') void router.navigate({ to: '/login', search: { redirect: href } });
});

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
