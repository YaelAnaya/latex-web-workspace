import { describe, expect, it } from 'vitest';
import { isCompletableCommand, isCompletableItem } from './completion-filter';
import { COMPLETION_TYPES } from './lsp-adapter';

describe('completion filter', () => {
  it('keeps named commands, with or without backslash, starred and @-internal', () => {
    for (const name of ['\\section', 'section', '\\section*', '\\@ifnextchar', '\\textbf']) expect(isCompletableCommand(name)).toBe(true);
  });

  it('drops control symbols', () => {
    for (const name of ['\\"', '\\#', '\\&', '\\\\', '\\,', '\\$', '\\%', '\\{', '\\ ', '"', '#', '\\1']) expect(isCompletableCommand(name)).toBe(false);
  });

  it('only filters command items; environments, citations and files pass through', () => {
    expect(isCompletableItem({ label: '#', kind: COMPLETION_TYPES.COMMAND })).toBe(false);
    expect(isCompletableItem({ label: '\\&' })).toBe(false);
    expect(isCompletableItem({ label: 'itemize', kind: COMPLETION_TYPES.ENVIRONMENT })).toBe(true);
    expect(isCompletableItem({ label: 'knuth:1984', kind: COMPLETION_TYPES.CITATION })).toBe(true);
    expect(isCompletableItem({ label: 'figs/a-b.pdf', kind: COMPLETION_TYPES.FILE })).toBe(true);
  });
});
