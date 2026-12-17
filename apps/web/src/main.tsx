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

async function boot() {
  // DEV ONLY, opt-in: break-ui worst-case datasets and their toggle appear only with ?data=worst|empty|one|huge
  // (kept for the session); "Demo data" turns them off again.
  if (import.meta.env.DEV) {
    const { currentDataset, installWorstCase } = await import('@/dev/worst-case/install');
    if (currentDataset() !== 'demo') {
      installWorstCase();
      const { DataToggle } = await import('@/dev/worst-case/DataToggle');
      const host = document.body.appendChild(document.createElement('div'));
      createRoot(host).render(<DataToggle />);
    }
  }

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
}

void boot();
