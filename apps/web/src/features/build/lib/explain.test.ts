import { describe, expect, it } from 'vitest';
import { explain } from './explain';

describe('explain', () => {
  it('reads the command TeX stopped at from the l.N context line', () => {
    expect(explain('Undefined control sequence.', 'chapters/intro.tex:42: Undefined control sequence.\nl.42 Como muestra \\citep')).toEqual({
      code: 'undefinedCommand',
      params: { command: '\\citep' },
    });
  });

  it('keeps the title without a command when the raw context is missing', () => {
    expect(explain('Undefined control sequence.')).toEqual({ code: 'undefinedCommand', params: { command: '' } });
  });

  it.each([
    ["Citation 'knuth1984' on page 3 undefined on input line 61.", 'undefinedCitation', { key: 'knuth1984' }],
    ["Reference `fig:model' on page 2 undefined on input line 9.", 'undefinedReference', { key: 'fig:model' }],
    ['Overfull \\hbox (12.4pt too wide) in paragraph at lines 27--29', 'overfull', { amount: '12.4' }],
    ["File `tikz.sty' not found.", 'fileNotFound', { file: 'tikz.sty' }],
    ['\\begin{figure} on input line 10 ended by \\end{table}.', 'mismatchedEnvironment', { begin: 'figure', end: 'table' }],
    ['biber: command not found', 'missingTool', { tool: 'biber' }],
    ['Missing $ inserted.', 'missingDollar', {}],
    ['There were undefined references.', 'undefinedReferences', {}],
    // TexLab
    ['Unused label', 'unusedLabel', { key: '' }],
    ['Unused entry', 'unusedEntry', { key: '' }],
    ['Undefined reference', 'undefinedReference', { key: '' }],
    ['Duplicate label', 'multiplyDefinedLabel', { key: '' }],
    ['Unexpected "}"', 'extraBrace', {}],
    ['Expecting a curly bracket: "}"', 'runawayArgument', {}],
  ] as const)('%s → %s', (message, code, params) => {
    expect(explain(message)).toEqual({ code, params });
  });

  it('returns null for messages it does not know', () => {
    expect(explain('Something unusual happened')).toBeNull();
  });
});
