import type { MissingPackage, PackageRequirement, PreambleInfo } from './preamble';
import { missingPackages } from './preamble';
import type { TFunction } from 'i18next';

export interface BuilderStatusAction {
  label: string;
  /** Accessible name when the visible label is too short on its own. */
  name?: string;
  /** Replaces the label once the action ran (copy → copied). */
  doneLabel?: string;
  run: () => void;
}

/** The single message a builder shows at a time, in the reserved footer line. */
export interface BuilderStatus {
  tone: 'error' | 'warning' | 'info';
  text: string;
  /** Longer explanation: tooltip and screen readers. */
  detail?: string;
  action?: BuilderStatusAction;
}

const usepackageLines = (missing: readonly MissingPackage[]) => missing.map((item) => `\\usepackage{${item.package}}`).join('\n');

/** Packages the preamble does not load, or a note when this file has no preamble to check. */
export function packageStatus(t: TFunction, needed: readonly PackageRequirement[], preamble: PreambleInfo): BuilderStatus | null {
  if (needed.length === 0) return null;
  if (!preamble.known) {
    return {
      tone: 'info',
      text: t('builders.packages.unknownTitle'),
      detail: t('builders.packages.unknown', { packages: needed.map((item) => item.package).join(', ') }),
    };
  }
  const missing = missingPackages(needed, preamble);
  if (missing.length === 0) return null;
  const lines = usepackageLines(missing);
  return {
    tone: 'warning',
    text: t('builders.packages.missing', { packages: missing.map((item) => item.package).join(', ') }),
    detail: t('builders.packages.missingHint', { lines }),
    action: {
      label: t('builders.copy'),
      name: t('builders.packages.copyLine', { lines }),
      doneLabel: t('builders.copied'),
      run: () => void navigator.clipboard.writeText(lines).catch(() => undefined),
    },
  };
}
