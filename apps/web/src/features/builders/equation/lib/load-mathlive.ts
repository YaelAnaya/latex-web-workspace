/**
 * Lazy MathLive loader. The library (and its custom element) is only fetched
 * when an equation dialog opens (FR-13). Fonts are served from our own origin
 * (`/mathlive/fonts`, copied by the `mathliveAssets` Vite plugin) and sounds
 * are disabled, so nothing is requested from a CDN.
 */
import type * as MathLive from 'mathlive';

export type MathLiveModule = typeof MathLive;

export const MATHLIVE_FONTS_PATH = 'mathlive/fonts';

let pending: Promise<MathLiveModule> | null = null;

export function loadMathLive(): Promise<MathLiveModule> {
  // The stylesheet is for formulas rendered outside the field (templates, symbols, placement).
  pending ??= Promise.all([import('mathlive'), import('mathlive/static.css')])
    .then(([module]) => {
      module.MathfieldElement.fontsDirectory = `${import.meta.env.BASE_URL}${MATHLIVE_FONTS_PATH}`;
      module.MathfieldElement.soundsDirectory = null;
      return module;
    })
    .catch((error: unknown) => {
      pending = null; // allow a retry after a transient chunk-load failure
      throw error;
    });
  return pending;
}
