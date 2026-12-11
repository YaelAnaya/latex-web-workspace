import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api } from '@/lib/api';
import { initI18n, i18next } from '@/lib/i18n';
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

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
