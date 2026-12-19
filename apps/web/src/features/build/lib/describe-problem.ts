import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/format';
import type { Explanation } from './explain';

/** Localized title + hint of a catalogue explanation (amounts in the user's locale, empty params dropped). */
export function describeExplanation(t: TFunction, language: string, explanation: Explanation, pkg: string | null = null): { title: string; hint: string } {
  const params = explanation.params.amount ? { ...explanation.params, amount: formatNumber(Number(explanation.params.amount), language) } : explanation.params;
  // Every placeholder any explanation may use, so one typed call fits all codes.
  const vars = { command: '', key: '', amount: '', file: '', name: '', begin: '', end: '', tool: '', package: pkg ?? '', ...params };
  const title = t(`explain.${explanation.code}.title`, vars).replace(/:\s*$/, '');
  const hint = pkg && explanation.code === 'undefinedCommand' ? t('explain.undefinedCommand.hintPackage', vars) : t(`explain.${explanation.code}.hint`, vars);
  return { title, hint };
}

const TOOL_LABELS: Record<string, string> = { tex: 'TeX', bibtex: 'BibTeX', biber: 'Biber', latexmk: 'latexmk' };

/** "TexLab" for LSP problems; the build tool's display name otherwise. */
export function problemSourceLabel(origin: 'lsp' | 'build', tool: string | null | undefined): string {
  if (origin === 'lsp') return 'TexLab';
  return tool ? (TOOL_LABELS[tool] ?? tool) : 'TeX';
}
