import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { initI18n } from '@/lib/i18n';

initI18n('es');

// findBy*/waitFor default to 1 s; the first async render of a panel can exceed that on a
// loaded host (CI runners, parallel workers), which made assertions flaky without any bug.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
});
