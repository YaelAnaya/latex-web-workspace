import 'i18next';
import type { Catalog } from './es';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    // Widened catalog: keys are type-checked; values are plain strings.
    resources: { translation: Catalog };
    returnNull: false;
  }
}
